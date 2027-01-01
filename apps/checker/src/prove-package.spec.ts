import type { CheckAnswer } from '@rattlebell/contract/checks';
import type { BellErrorCode, BellResult } from '@rattlebell/contract/errors';
import type {
  BuiltCrate,
  CheckProofRun,
  CrateAnswer,
  ProofOutcome,
  ProvedProgram,
} from '@rattlebell/proof-system/proof-system';

import type { CheckedPackage } from './checked-packages.fixtures.ts';
import type { ProverJob, ProverReport } from './prover-job.ts';

import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { specIntegrities } from '@rattlebell/contract/listed-toolchains.fixtures';
import { programNameSchema } from '@rattlebell/contract/names';
import { cutMessage } from '@rattlebell/contract/reported-text';
import { buildSpecProgram } from '@rattlebell/proof-system/proof-crate.fixtures';
import { describe, expect, it } from 'vitest';

import {
  acceptedAnswer,
  buildCheckedPackage,
  buildParserPackages,
  parserName,
  parserVersion,
  textName,
  textVersion,
} from './checked-packages.fixtures.ts';
import { proveJob } from './prove-package.ts';
import { createParserProverJob } from './prover-job.fixtures.ts';
import { buildProvedProgramPath } from './prover-job.ts';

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
  // The proof system leaves its programs below the work folder of a run.
  proveSpecPrograms?: (run: CheckProofRun) => Promise<ProvedProgram[]>;
  msLeft?: number;
}): Promise<SpecProof> =>
{
  const job = await createParserProverJob(params.packages, {
    proofDeadlineMs: NOW_MS + (params.msLeft ?? 599_900),
    builtCrates: params.builtCrates ?? [],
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

  const textBuiltCrate: BuiltCrate = {
    name: textName,
    version: textVersion,
    folderPath: '/given/core_text',
    files: { 'core_text.rti': { integrity: specIntegrities.compilerIntegrity, sizeBytes: 12 } },
    assumed: { functionNames: ['core_text::getpid'], isComplete: true },
  };

  it('hands over the built crates of the job, and answers what the proof system does', async () =>
  {
    const { parser, text } = buildParserPackages();
    const proof = await proveSpecPackages({ packages: [parser, text], builtCrates: [textBuiltCrate] });

    expect(proof.runs[0]?.builtCrates).toEqual([textBuiltCrate]);
    expect(proof.answer).toEqual(acceptedAnswer);
    expect(proof.isBuiltCrateMismatch).toBe(false);
  });

  const longMismatchText = `rattlebell got the file core_text.rti with another integrity ${'x'.repeat(5000)}`;

  it.each<{ title: string; code: BellErrorCode; builtCrates: BuiltCrate[]; isMismatch: boolean; }>([
    {
      title: 'reports the mismatch of a file of a built crate, which the answer names within its bound',
      code: 'integrity-mismatch',
      builtCrates: [textBuiltCrate],
      isMismatch: true,
    },
    {
      title: 'reports no mismatch for another fault of a run that was handed built crates',
      code: 'build-failed',
      builtCrates: [textBuiltCrate],
      isMismatch: false,
    },
    {
      title: 'reports no mismatch for a run that was handed no built crate',
      code: 'integrity-mismatch',
      builtCrates: [],
      isMismatch: false,
    },
  ])('$title', async ({ code, builtCrates, isMismatch }) =>
  {
    const { parser, text } = buildParserPackages();
    const proof = await proveSpecPackages({
      packages: [parser, text],
      builtCrates: builtCrates,
      outcome: { success: false, error: { code: code, message: longMismatchText, fix: 'Run it again.' } },
    });

    expect(proof.answer).toEqual(buildExpectedNoVerdict(cutMessage(longMismatchText)));
    expect(proof.isBuiltCrateMismatch).toBe(isMismatch);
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

  it('answers no verdict for packages that make no project, and starts no proof', async () =>
  {
    const { parser } = buildParserPackages();
    const proof = await proveSpecPackages({ packages: [parser] });

    expect(proof.answer).toEqual(
      buildExpectedNoVerdict('acme__parser depends on core_text, which the check does not name'),
    );
    expect(proof.runs).toEqual([]);
  });
});
