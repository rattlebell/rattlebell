import type { CheckAnswer } from '@rattlebell/contract/checks';
import type { BellResult } from '@rattlebell/contract/errors';
import type {
  CrateAnswer,
  ProofOutcome,
  ProofRun,
  ProofSystem,
  ProvedProgram,
} from '@rattlebell/proof-system/proof-system';

import type { CheckedPackage } from './checked-packages.fixtures.ts';
import type { ProverJob, ProverReport } from './prover-job.ts';

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { removeTemporaryFolders } from '@rattlebell/archive/archive.fixtures';
import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { programNameSchema } from '@rattlebell/contract/names';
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
import { buildProvedProgramPath } from './prover-job.ts';

const NOW_MS = Date.UTC(2026, 11, 21, 9, 0);

type SpecProof = ProverReport & {
  runs: ProofRun[];
  job: ProverJob;
  reportedLines: string[];
};

// The proof system leaves its programs below the work folder of a run.
type AnswerSpecRun = (run: ProofRun) => Promise<BellResult<ProofOutcome>>;

const buildSpecProofSystem = (runs: ProofRun[], answerRun: AnswerSpecRun): ProofSystem =>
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

      return answerRun(run);
    },
    buildProject: refuseRun,
    loadContracts: refuseRun,
  };
};

const proveSpecPackages = async (params: {
  packages: CheckedPackage[];
  rootAnswer?: CheckAnswer;
  outcome?: BellResult<ProofOutcome>;
  proveSpecPrograms?: (run: ProofRun) => Promise<ProvedProgram[]>;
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
  const reportedLines: string[] = [];
  const report = await proveJob({
    job: job,
    proofSystem: buildSpecProofSystem(runs, async (run) =>
    {
      const programs = await params.proveSpecPrograms?.(run) ?? [];

      return params.outcome ?? { success: true, value: { crates: crates, programs: programs } };
    }),
    now: () => NOW_MS,
    reportLine: (line) =>
    {
      reportedLines.push(line);
    },
  });

  return { ...report, runs: runs, job: job, reportedLines: reportedLines };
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

  it('proves the programs of the version under check with it, leaves their files where the runner looks, and names one whose file is gone', async () =>
  {
    const dependency = await buildCheckedPackage({
      name: textName,
      version: textVersion,
      dependencies: {},
      extraFiles: { 'bins/read/src/main.rt': 'fn main() {}\n' },
    });
    const parser = await buildCheckedPackage({
      name: parserName,
      version: parserVersion,
      dependencies: { [textName]: '^2.0.0' },
      extraFiles: { 'bins/serve/src/main.rt': 'fn main() {}\n', 'bins/tool.rt': 'fn main() {}\n' },
    });
    const serveName = programNameSchema.parse('serve');
    const proof = await proveSpecPackages({
      packages: [parser, dependency],
      proveSpecPrograms: async (run) =>
      {
        const filePath = join(run.workFolderPath, 'serve');
        await writeFile(filePath, 'the program');

        return [
          { name: serveName, filePath: filePath, integrity: specIntegrities.compilerIntegrity },
          {
            name: programNameSchema.parse('gone'),
            filePath: join(run.workFolderPath, 'gone'),
            integrity: specIntegrities.compilerIntegrity,
          },
        ];
      },
    });

    expect(proof.runs[0]?.project.programs).toEqual({
      found: [{ name: 'serve', folderPath: 'bins/serve', rootFilePath: 'src/main.rt' }],
      faults: [expect.stringMatching(/^"bins\/tool\.rt" belongs to no program/u)],
    });
    expect(proof.programs).toEqual([
      { name: 'serve', integrity: specIntegrities.compilerIntegrity },
      { name: 'gone', integrity: specIntegrities.compilerIntegrity },
    ]);
    expect(await readFile(buildProvedProgramPath(proof.job, serveName), 'utf8')).toBe('the program');
    expect(proof.reportedLines).toEqual(['the file of the program gone could not be moved: ENOENT']);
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
