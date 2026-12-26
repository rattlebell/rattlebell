import type { CheckAnswer } from '@rattlebell/contract/checks';
import type { BellResult } from '@rattlebell/contract/errors';
import type { CrateAnswer, ProofOutcome, ProofRun, ProofSystem } from '@rattlebell/proof-system/proof-system';

import type { CheckedPackage } from './checked-packages.fixtures.ts';
import type { ProverJob, ProverOutput } from './prover-job.ts';

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { removeTemporaryFolders } from '@rattlebell/archive/archive.fixtures';
import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { buildSpecIntegrity } from '@rattlebell/contract/listed-toolchains.fixtures';
import { afterEach, describe, expect, it } from 'vitest';

import {
  buildCheckedPackage,
  buildParserPackages,
  checkIdentity,
  parserName,
  parserVersion,
  textName,
  textVersion,
} from './checked-packages.fixtures.ts';
import { proveJob } from './prove-package.ts';

const NOW_MS = Date.UTC(2026, 11, 21, 9, 0);

const acceptedAnswer: CheckAnswer = {
  state: 'accepted',
  cause: { kind: 'proved', assumed: { functionNames: [], isComplete: true } },
};

const timedOutAnswer: CheckAnswer = { state: 'undecided', cause: { kind: 'timed-out', timeoutSeconds: 599 } };

type SpecProof = {
  output: ProverOutput;
  runs: ProofRun[];
  job: ProverJob;
};

const buildSpecProofSystem = (runs: ProofRun[], outcome: BellResult<ProofOutcome>): ProofSystem =>
{
  const refuseRun = (): never =>
  {
    throw new Error('A check proves and does nothing else.');
  };

  return {
    identity: { name: 'spec', methodVersion: 1 },
    proveProject: (run) =>
    {
      runs.push(run);

      return Promise.resolve(outcome);
    },
    buildProject: refuseRun,
    loadContracts: refuseRun,
  };
};

const proveSpecPackages = async (params: {
  packages: CheckedPackage[];
  rootAnswer?: CheckAnswer;
  outcome?: BellResult<ProofOutcome>;
  msLeft?: number;
}): Promise<SpecProof> =>
{
  const folderPath = await createTemporaryFolder();
  const workFolderPath = join(folderPath, 'work');

  await mkdir(workFolderPath);

  const packages: ProverJob['packages'] = [];

  for (const { name, version, integrity, tarball } of params.packages)
  {
    const tarballFilePath = join(folderPath, `${name}.tgz`);

    await writeFile(tarballFilePath, tarball);
    packages.push({ name: name, version: version, integrity: integrity, tarballFilePath: tarballFilePath });
  }

  const job: ProverJob = {
    rootName: parserName,
    packages: packages,
    toolchain: {
      compiler: checkIdentity.compiler,
      integrities: {
        compilerIntegrity: buildSpecIntegrity('c'),
        buildIntegrity: buildSpecIntegrity('b'),
        proofKitIntegrity: buildSpecIntegrity('p'),
      },
      folderPath: '/opt/toolchain',
    },
    workFolderPath: workFolderPath,
    proofDeadlineMs: NOW_MS + (params.msLeft ?? 599_900),
  };
  const crates: CrateAnswer[] = [
    { name: textName, version: textVersion, answer: acceptedAnswer },
    { name: parserName, version: parserVersion, answer: params.rootAnswer ?? acceptedAnswer },
  ];
  const runs: ProofRun[] = [];
  const output = await proveJob({
    job: job,
    proofSystem: buildSpecProofSystem(runs, params.outcome ?? { success: true, value: { crates: crates } }),
    now: () => NOW_MS,
    reportLine: () =>
    {
      // The specs read no line.
    },
  });

  return { output: output, runs: runs, job: job };
};

afterEach(async () =>
{
  await removeTemporaryFolders();
});

describe('proveJob', () =>
{
  it('proves the unpacked packages with the toolchain of the job, and answers for the version under check', async () =>
  {
    const { parser, text } = await buildParserPackages();
    const rootAnswer: CheckAnswer = {
      state: 'refused',
      cause: { kind: 'dependency-refused', name: textName, version: textVersion },
    };
    const proof = await proveSpecPackages({ packages: [parser, text], rootAnswer: rootAnswer });
    const [run] = proof.runs;

    expect(proof.output).toEqual({ kind: 'answered', answer: rootAnswer });
    expect(proof.runs).toHaveLength(1);
    expect(run?.project.crates.map((crate) => crate.name)).toEqual([textName, parserName]);
    expect(run?.timeoutSeconds).toBe(599);
    expect(run?.toolchain).toEqual({
      compiler: checkIdentity.compiler,
      integrities: proof.job.toolchain.integrities,
      buildFolderPath: '/opt/toolchain',
      proofKitFolderPath: '/opt/toolchain',
    });
    expect(await readFile(join(run?.project.crates[0]?.folderPath ?? '', 'src', 'lib.rt'), 'utf8')).toBe(
      '// The root of core_text.\n',
    );
  });

  it('leaves the timeout of a proof to the runner, which knows the one of the check', async () =>
  {
    const { parser, text } = await buildParserPackages();
    const proof = await proveSpecPackages({ packages: [parser, text], rootAnswer: timedOutAnswer });

    expect(proof.output).toEqual({ kind: 'timed-out' });
  });

  it('starts no proof with less than a second left', async () =>
  {
    const { parser, text } = await buildParserPackages();
    const proof = await proveSpecPackages({ packages: [parser, text], msLeft: 999 });

    expect(proof.output).toEqual({ kind: 'timed-out' });
    expect(proof.runs).toEqual([]);
  });

  it('fails with the message of a proof system that could not run', async () =>
  {
    const { parser, text } = await buildParserPackages();
    const proof = await proveSpecPackages({
      packages: [parser, text],
      outcome: {
        success: false,
        error: { code: 'build-failed', message: 'the disk is full', fix: 'Free some space.' },
      },
    });

    expect(proof.output).toEqual({ kind: 'failed', reason: 'the disk is full' });
  });

  it('fails for a dependency the check does not name', async () =>
  {
    const { parser } = await buildParserPackages();
    const proof = await proveSpecPackages({ packages: [parser] });

    expect(proof.output).toEqual({
      kind: 'failed',
      reason: 'acme__parser depends on core_text, which the check does not name',
    });
  });

  it('fails for a package of the check that nothing depends on', async () =>
  {
    const parser = await buildCheckedPackage({ name: parserName, version: parserVersion, dependencies: {} });
    const { text } = await buildParserPackages();
    const proof = await proveSpecPackages({ packages: [parser, text] });

    expect(proof.output).toEqual({
      kind: 'failed',
      reason: 'the check names core_text, which no package of it depends on',
    });
  });

  it.each([
    {
      title: 'another version',
      manifestChanges: { version: '1.5.0' },
      reason: 'the tarball of acme__parser 1.4.0 holds acme__parser 1.5.0',
    },
    {
      title: 'an invalid manifest',
      manifestChanges: { version: 'latest' },
      reason: 'the tarball of acme__parser 1.4.0 holds no valid rattlebell.json',
    },
  ])('fails for a tarball with $title, and starts no proof', async (testCase) =>
  {
    const parser = await buildCheckedPackage({
      name: parserName,
      version: parserVersion,
      dependencies: {},
      manifestChanges: testCase.manifestChanges,
    });
    const proof = await proveSpecPackages({ packages: [parser] });

    expect(proof.output).toEqual({ kind: 'failed', reason: testCase.reason });
    expect(proof.runs).toEqual([]);
  });

  it('fails for a tarball of another integrity', async () =>
  {
    const { parser, text } = await buildParserPackages();
    const proof = await proveSpecPackages({ packages: [{ ...parser, tarball: text.tarball }, text] });

    expect(proof.output).toEqual({
      kind: 'failed',
      reason: expect.stringMatching(/^the tarball of acme__parser 1\.4\.0 was not unpacked: .+/u) as unknown,
    });
  });
});
