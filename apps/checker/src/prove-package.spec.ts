import type { CheckAnswer } from '@rattlebell/contract/checks';
import type { BellResult } from '@rattlebell/contract/errors';
import type { CrateAnswer, ProofOutcome, ProofRun, ProofSystem } from '@rattlebell/proof-system/proof-system';

import type { CheckedPackage } from './checked-packages.fixtures.ts';
import type { ProverJob } from './prover-job.ts';

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { removeTemporaryFolders } from '@rattlebell/archive/archive.fixtures';
import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { afterEach, describe, expect, it } from 'vitest';

import {
  acceptedAnswer,
  buildCheckedPackage,
  buildParserPackages,
  checkIdentity,
  parserName,
  parserVersion,
  specIntegrities,
  textName,
  textVersion,
} from './checked-packages.fixtures.ts';
import { proveJob } from './prove-package.ts';

const NOW_MS = Date.UTC(2026, 11, 21, 9, 0);

type SpecProof = {
  answer: CheckAnswer;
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
      integrities: specIntegrities,
      folderPath: '/opt/toolchain',
    },
    workFolderPath: workFolderPath,
    proofDeadlineMs: NOW_MS + (params.msLeft ?? 599_900),
    timeoutSeconds: 3600,
  };
  const crates: CrateAnswer[] = [
    { name: textName, version: textVersion, answer: acceptedAnswer },
    { name: parserName, version: parserVersion, answer: params.rootAnswer ?? acceptedAnswer },
  ];
  const runs: ProofRun[] = [];
  const answer = await proveJob({
    job: job,
    proofSystem: buildSpecProofSystem(
      runs,
      params.outcome ?? { success: true, value: { crates: crates, programs: [] } },
    ),
    now: () => NOW_MS,
    reportLine: () =>
    {
      // The specs read no line.
    },
  });

  return { answer: answer, runs: runs, job: job };
};

const buildExpectedNoVerdict = (reason: unknown): unknown =>
{
  return { state: 'undecided', cause: { kind: 'no-verdict', message: reason } };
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

    expect(proof.answer).toEqual(rootAnswer);
    expect(proof.runs).toHaveLength(1);
    expect(run?.project.crates.map((crate) => crate.name)).toEqual([textName, parserName]);
    expect(run?.timeoutSeconds).toBe(599);
    expect(run?.toolchain).toEqual(proof.job.toolchain);
    expect(await readFile(join(run?.project.crates[0]?.folderPath ?? '', 'src', 'lib.rt'), 'utf8')).toBe(
      '// The root of core_text.\n',
    );
  });

  it('names the timeout of the check for a proof that ran out of its own', async () =>
  {
    const { parser, text } = await buildParserPackages();
    const proof = await proveSpecPackages({
      packages: [parser, text],
      rootAnswer: { state: 'undecided', cause: { kind: 'timed-out', timeoutSeconds: 599 } },
    });

    expect(proof.answer).toEqual({ state: 'undecided', cause: { kind: 'timed-out', timeoutSeconds: 3600 } });
  });

  it('starts no proof with less than a second left', async () =>
  {
    const { parser, text } = await buildParserPackages();
    const proof = await proveSpecPackages({ packages: [parser, text], msLeft: 999 });

    expect(proof.answer).toEqual({ state: 'undecided', cause: { kind: 'timed-out', timeoutSeconds: 3600 } });
    expect(proof.runs).toEqual([]);
  });

  it('answers no verdict with the message of a proof system that could not run', async () =>
  {
    const { parser, text } = await buildParserPackages();
    const proof = await proveSpecPackages({
      packages: [parser, text],
      outcome: {
        success: false,
        error: { code: 'build-failed', message: 'the disk is full', fix: 'Free some space.' },
      },
    });

    expect(proof.answer).toEqual(buildExpectedNoVerdict('the disk is full'));
  });

  it('answers no verdict for a dependency the check does not name', async () =>
  {
    const { parser } = await buildParserPackages();
    const proof = await proveSpecPackages({ packages: [parser] });

    expect(proof.answer).toEqual(
      buildExpectedNoVerdict('acme__parser depends on core_text, which the check does not name'),
    );
  });

  it('answers no verdict for a package of the check that nothing depends on', async () =>
  {
    const parser = await buildCheckedPackage({ name: parserName, version: parserVersion, dependencies: {} });
    const { text } = await buildParserPackages();
    const proof = await proveSpecPackages({ packages: [parser, text] });

    expect(proof.answer).toEqual(
      buildExpectedNoVerdict('the check names core_text, which no package of it depends on'),
    );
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
  ])('answers no verdict for a tarball with $title, and starts no proof', async (testCase) =>
  {
    const parser = await buildCheckedPackage({
      name: parserName,
      version: parserVersion,
      dependencies: {},
      manifestChanges: testCase.manifestChanges,
    });
    const proof = await proveSpecPackages({ packages: [parser] });

    expect(proof.answer).toEqual(buildExpectedNoVerdict(testCase.reason));
    expect(proof.runs).toEqual([]);
  });

  it('answers no verdict for a tarball of another integrity', async () =>
  {
    const { parser, text } = await buildParserPackages();
    const proof = await proveSpecPackages({ packages: [{ ...parser, tarball: text.tarball }, text] });

    expect(proof.answer).toEqual(
      buildExpectedNoVerdict(expect.stringMatching(/^the tarball of acme__parser 1\.4\.0 was not unpacked: .+/u)),
    );
  });
});
