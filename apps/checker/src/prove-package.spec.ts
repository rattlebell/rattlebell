import type { CheckAnswer } from '@rattlebell/contract/checks';
import type { BellResult } from '@rattlebell/contract/errors';
import type { ProofProjectUnread } from '@rattlebell/proof-system/proof-crate';
import type {
  CheckProofRun,
  CrateAnswer,
  ProofOutcome,
  ProvedProgram,
  TakenCrate,
} from '@rattlebell/proof-system/proof-system';

import type { CheckedPackage } from './checked-packages.fixtures.ts';
import type { ProverJob, ProverReport } from './prover-job.ts';

import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { specIntegrities } from '@rattlebell/contract/listed-toolchains.fixtures';
import { programNameSchema } from '@rattlebell/contract/names';
import { loadProofProject } from '@rattlebell/proof-system/proof-crate';
import { buildSpecInternalCrate, buildSpecProgram } from '@rattlebell/proof-system/proof-crate.fixtures';
import { describe, expect, it, vi } from 'vitest';

import {
  acceptedAnswer,
  buildCheckedPackage,
  buildParserPackages,
  checkIdentity,
  parserName,
  parserVersion,
  textName,
  textVersion,
} from './checked-packages.fixtures.ts';
import { proveJob } from './prove-package.ts';
import { createSpecProverJob } from './prover-job.fixtures.ts';
import { buildProvedProgramPath } from './prover-job.ts';

vi.mock('@rattlebell/proof-system/proof-crate', { spy: true });

const NOW_MS = Date.UTC(2026, 11, 21, 9, 0);

type SpecProof = ProverReport & {
  runs: CheckProofRun[];
  job: ProverJob;
  reportedLines: string[];
};

const proveSpecPackages = async (params: {
  packages: CheckedPackage[];
  dependencyAnswer?: CheckAnswer;
  rootAnswer?: CheckAnswer;
  outcome?: BellResult<ProofOutcome>;
  builtCrates?: ProverJob['builtCrates'];
  takenCrates?: TakenCrate[];
  // The proof system leaves its programs below the work folder of a run.
  proveSpecPrograms?: (run: CheckProofRun) => Promise<ProvedProgram[]>;
  msLeft?: number;
}): Promise<SpecProof> =>
{
  const job = await createSpecProverJob({
    folderPath: await createTemporaryFolder(),
    rootName: parserName,
    packages: params.packages,
    toolchain: {
      compiler: checkIdentity.compiler,
      integrities: specIntegrities,
      folderPath: '/opt/toolchain',
    },
    builtCrates: params.builtCrates ?? [],
    proofDeadlineMs: NOW_MS + (params.msLeft ?? 599_900),
  });
  const crates: CrateAnswer[] = [
    { name: textName, version: textVersion, answer: params.dependencyAnswer ?? acceptedAnswer },
    { name: parserName, version: parserVersion, answer: params.rootAnswer ?? acceptedAnswer },
  ];
  const runs: CheckProofRun[] = [];
  const reportedLines: string[] = [];
  const report = await proveJob({
    job: job,
    proofSystem: {
      proveProject: async (run) =>
      {
        runs.push(run);

        const programs = await params.proveSpecPrograms?.(run) ?? [];

        return params.outcome ?? {
          success: true,
          value: {
            crates: crates,
            programs: programs,
            findings: { entries: [], isComplete: true },
            proofInputDigest: null,
            takenCrates: params.takenCrates ?? [],
          },
        };
      },
    },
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

describe('proveJob', () =>
{
  it('proves the unpacked packages with the toolchain of the job, and answers for the version under check', async () =>
  {
    const { parser, text } = buildParserPackages();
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

  it('hands over the built crates of the job, and reports the taken ones', async () =>
  {
    const { parser, text } = buildParserPackages();
    const builtCrate = {
      name: textName,
      version: textVersion,
      folderPath: '/given/core_text',
      fileIntegrities: { 'core_text.rti': specIntegrities.compilerIntegrity },
    };
    const takenCrates = [{ name: textName, version: textVersion }];
    const proof = await proveSpecPackages({
      packages: [parser, text],
      builtCrates: [builtCrate],
      takenCrates: takenCrates,
    });

    expect(proof.runs[0]?.builtCrates).toEqual([builtCrate]);
    expect(proof.takenCrates).toEqual(takenCrates);
  });

  it('proves the programs of the version under check with it, leaves their files where the runner looks, and names one whose file is gone', async () =>
  {
    const dependency = buildCheckedPackage({
      name: textName,
      version: textVersion,
      dependencies: {},
      extraFiles: { 'bins/read/src/main.rt': 'fn main() {}\n' },
    });
    const parser = buildCheckedPackage({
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
      found: [buildSpecProgram('serve')],
      faults: [expect.stringMatching(/^"bins\/tool\.rt" belongs to no program/u)],
    });
    expect(proof.programs).toEqual([
      { name: 'serve', integrity: specIntegrities.compilerIntegrity },
      { name: 'gone', integrity: specIntegrities.compilerIntegrity },
    ]);
    expect(await readFile(buildProvedProgramPath(proof.job, serveName), 'utf8')).toBe('the program');
    expect(proof.reportedLines).toEqual(['the file of the program gone could not be moved: ENOENT']);
  });

  it('hands over the internal crates of each package, and which ones its crates and programs use', async () =>
  {
    const dependency = buildCheckedPackage({
      name: textName,
      version: textVersion,
      dependencies: {},
      extraFiles: { 'src/trim.rt': 'use core_text___table::rows;\n', 'crates/table/src/lib.rt': '' },
    });
    const parser = buildCheckedPackage({
      name: parserName,
      version: parserVersion,
      dependencies: { [textName]: '^2.0.0' },
      extraFiles: {
        'crates/codec/src/lib.rt': '',
        'bins/serve/src/main.rt': 'use acme__parser___codec::decode;\n',
      },
    });
    const proof = await proveSpecPackages({ packages: [parser, dependency] });

    expect(proof.runs[0]?.project).toMatchObject({
      crates: [
        {
          name: textName,
          usedCrateNames: ['core_text___table'],
          internalCrates: { found: [buildSpecInternalCrate('core_text___table')], faults: [] },
        },
        {
          name: parserName,
          usedCrateNames: [],
          internalCrates: { found: [buildSpecInternalCrate('acme__parser___codec')], faults: [] },
        },
      ],
      programs: { found: [buildSpecProgram('serve', ['acme__parser___codec'])], faults: [] },
    });
  });

  it('hands over a package inside the version under check as a fault, since it would read as proved', async () =>
  {
    const parser = buildCheckedPackage({
      name: parserName,
      version: parserVersion,
      dependencies: {},
      extraFiles: {
        'crates/codec/rattlebell.json': '{}',
        'crates/codec/src/lib.rt': '',
        'bins/serve/rattlebell.json': '{}',
        'bins/serve/src/main.rt': 'fn main() {}\n',
      },
    });
    const proof = await proveSpecPackages({ packages: [parser] });
    const project = proof.runs[0]?.project;

    expect(project?.crates[0]?.internalCrates).toEqual({
      found: [],
      faults: [expect.stringMatching(/^the folder "crates\/codec" holds a rattlebell\.json/u)],
    });
    expect(project?.programs).toEqual({
      found: [],
      faults: [expect.stringMatching(/^the folder "bins\/serve" holds a rattlebell\.json/u)],
    });
  });

  it.each<{ part: ProofProjectUnread['part']; reason: string; }>([
    {
      part: 'internal-crates',
      reason: 'the internal crates of the tarball of acme__parser 1.4.0 could not be read: EIO',
    },
    { part: 'programs', reason: 'the programs of acme__parser 1.4.0 could not be read: EIO' },
  ])('answers no verdict where the system does not let it read the $part, and starts no proof', async (testCase) =>
  {
    const parser = buildCheckedPackage({ name: parserName, version: parserVersion, dependencies: {} });

    vi.mocked(loadProofProject).mockImplementationOnce((params) =>
    {
      return Promise.resolve({ kind: 'unread', source: params.root, part: testCase.part, code: 'EIO' });
    });

    const proof = await proveSpecPackages({ packages: [parser] });

    expect(proof.answer).toEqual(buildExpectedNoVerdict(testCase.reason));
    expect(proof.runs).toEqual([]);
  });

  it('names the timeout of the check for a proof that ran out of its own', async () =>
  {
    const { parser, text } = buildParserPackages();
    const proof = await proveSpecPackages({
      packages: [parser, text],
      rootAnswer: { state: 'undecided', cause: { kind: 'timed-out', timeoutSeconds: 599 } },
    });

    expect(proof.answer).toEqual({ state: 'undecided', cause: { kind: 'timed-out', timeoutSeconds: 3600 } });
  });

  it.each<{ dependencyAnswer: CheckAnswer; line: string; }>([
    {
      dependencyAnswer: {
        state: 'undecided',
        cause: { kind: 'no-verdict', message: "can't write out/x.rto:\n  No space left on device (os error 28)" },
      },
      line: "core_text 2.0.1 is undecided: can't write out/x.rto: No space left on device (os error 28)",
    },
    {
      dependencyAnswer: { state: 'undecided', cause: { kind: 'timed-out', timeoutSeconds: 599 } },
      line: 'core_text 2.0.1 is undecided: the time ran out',
    },
  ])('reports why the run stopped below the version under check: $line', async ({ dependencyAnswer, line }) =>
  {
    const { parser, text } = buildParserPackages();
    const rootAnswer: CheckAnswer = { state: 'undecided', cause: { kind: 'not-reached' } };
    const proof = await proveSpecPackages({
      packages: [parser, text],
      dependencyAnswer: dependencyAnswer,
      rootAnswer: rootAnswer,
    });

    expect(proof.answer).toEqual(rootAnswer);
    expect(proof.reportedLines).toEqual([line]);
  });

  it('reports no package below a version whose own answer names the cause', async () =>
  {
    const { parser, text } = buildParserPackages();
    const noVerdictAnswer: CheckAnswer = {
      state: 'undecided',
      cause: { kind: 'no-verdict', message: 'cargo-rattle was killed by SIGKILL' },
    };
    const proof = await proveSpecPackages({
      packages: [parser, text],
      dependencyAnswer: noVerdictAnswer,
      rootAnswer: noVerdictAnswer,
    });

    expect(proof.answer).toEqual(noVerdictAnswer);
    expect(proof.reportedLines).toEqual([]);
  });

  it('starts no proof with less than a second left', async () =>
  {
    const { parser, text } = buildParserPackages();
    const proof = await proveSpecPackages({ packages: [parser, text], msLeft: 999 });

    expect(proof.answer).toEqual({ state: 'undecided', cause: { kind: 'timed-out', timeoutSeconds: 3600 } });
    expect(proof.runs).toEqual([]);
  });

  it('answers no verdict with the message of a proof system that could not run', async () =>
  {
    const { parser, text } = buildParserPackages();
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
    const { parser } = buildParserPackages();
    const proof = await proveSpecPackages({ packages: [parser] });

    expect(proof.answer).toEqual(
      buildExpectedNoVerdict('acme__parser depends on core_text, which the check does not name'),
    );
  });

  it('answers no verdict for a package of the check that nothing depends on', async () =>
  {
    const parser = buildCheckedPackage({ name: parserName, version: parserVersion, dependencies: {} });
    const { text } = buildParserPackages();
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
    const parser = buildCheckedPackage({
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
    const { parser, text } = buildParserPackages();
    const proof = await proveSpecPackages({ packages: [{ ...parser, tarball: text.tarball }, text] });

    expect(proof.answer).toEqual(
      buildExpectedNoVerdict(expect.stringMatching(/^the tarball of acme__parser 1\.4\.0 was not unpacked: .+/u)),
    );
  });
});
