import type { CheckAnswer } from '@rattlebell/contract/checks';
import type { BellError } from '@rattlebell/contract/errors';
import type { ToolHost } from '@rattlebell/proof-system/cargo-rattle';
import type { CrateAnswer, ProjectProver, ProofSystem, ProvedProgram } from '@rattlebell/proof-system/proof-system';

import type { ProverJob, ProverReport } from './prover-job.ts';

import { mkdir, readFile, rename } from 'node:fs/promises';
import { dirname } from 'node:path';

import { buildTimedOutAnswer, cutMessage } from '@rattlebell/contract/reported-text';
import { attemptSystemCall } from '@rattlebell/contract/system-call';
import { createCargoRattle, startNativeTool } from '@rattlebell/proof-system/cargo-rattle';

import { loadJobProject } from './job-project.ts';
import {
  buildAnswerReport,
  buildNoVerdictReport,
  buildProofFolderPath,
  buildProvedProgramPath,
  proverJobSchema,
} from './prover-job.ts';

// The Python of the image.
const PYTHON_PATH = '/usr/bin/python3';
// The image holds take-crates.py of the proof system here.
export const CRATE_TAKER_PATH = '/opt/rattlebell/take-crates.py';

// null for a package that is decided, and for one that only waited for another.
const findUndecidedCause = (answer: CheckAnswer): string | null =>
{
  if (answer.state !== 'undecided')
  {
    return null;
  }

  switch (answer.cause.kind)
  {
    case 'no-verdict':
      // On one line, since the runner logs each line on its own.
      return answer.cause.message.replaceAll(/\s+/gu, ' ');
    case 'timed-out':
      return 'the time ran out';
    case 'not-reached':
      return null;
  }
};

const buildUndecidedLines = (answers: CrateAnswer[]): string[] =>
{
  return answers.flatMap(({ name, version, answer }) =>
  {
    const cause = findUndecidedCause(answer);

    return cause === null ? [] : [`${name} ${version} is undecided: ${cause}`];
  });
};

const getRootAnswer = (job: ProverJob, answers: CrateAnswer[]): CheckAnswer =>
{
  const root = answers.find((crate) => crate.name === job.rootName);

  if (root === undefined)
  {
    throw new Error(`The proof system answered nothing for the root ${job.rootName}.`);
  }

  return root.answer.state === 'undecided' && root.answer.cause.kind === 'timed-out'
    ? buildTimedOutAnswer(job.timeoutSeconds)
    : root.answer;
};

// Moves the file of each program to where the runner looks for it. The proof of a program holds without its file, so one
// that does not move is named all the same, and the runner finds it missing.
const collectPrograms = async (params: {
  job: ProverJob;
  provedPrograms: ProvedProgram[];
  reportLine: (line: string) => void;
}): Promise<ProverReport['programs']> =>
{
  const programs: ProverReport['programs'] = [];

  for (const { name, filePath, integrity } of params.provedPrograms)
  {
    const targetFilePath = buildProvedProgramPath(params.job, name);
    const moved = await attemptSystemCall(async () =>
    {
      await mkdir(dirname(targetFilePath), { recursive: true });
      await rename(filePath, targetFilePath);
    });

    if (!moved.success)
    {
      params.reportLine(`the file of the program ${name} could not be moved: ${moved.error.code}`);
    }

    programs.push({ name: name, integrity: integrity });
  }

  return programs;
};

// The files of the built crates are the only ones a proof compares with a hash, so no other fault has the code.
const findBuiltCrateMismatch = (job: ProverJob, error: BellError): string | null =>
{
  return job.builtCrates.length > 0 && error.code === 'integrity-mismatch' ? cutMessage(error.message) : null;
};

export const proveJob = async (params: {
  job: ProverJob;
  proofSystem: ProjectProver;
  now: () => number;
  reportLine: (line: string) => void;
}): Promise<ProverReport> =>
{
  const project = await loadJobProject(params.job, params.job.workFolderPath);

  if (!project.success)
  {
    return buildNoVerdictReport(project.error);
  }

  const secondsLeft = Math.floor((params.job.proofDeadlineMs - params.now()) / 1000);

  if (secondsLeft < 1)
  {
    return buildAnswerReport(buildTimedOutAnswer(params.job.timeoutSeconds));
  }

  const proofFolderPath = buildProofFolderPath(params.job);

  await mkdir(proofFolderPath);

  const outcome = await params.proofSystem.proveProject({
    project: project.value,
    toolchain: params.job.toolchain,
    workFolderPath: proofFolderPath,
    timeoutSeconds: secondsLeft,
    reportLine: params.reportLine,
    builtCrates: params.job.builtCrates,
  });

  if (!outcome.success)
  {
    return {
      ...buildNoVerdictReport(outcome.error.message),
      builtCrateMismatch: findBuiltCrateMismatch(params.job, outcome.error),
    };
  }

  const rootAnswer = getRootAnswer(params.job, outcome.value.crates);

  // The report holds the answer of the root alone, which then names neither the package below nor its cause.
  if (rootAnswer.state === 'undecided' && rootAnswer.cause.kind === 'not-reached')
  {
    for (const line of buildUndecidedLines(outcome.value.crates))
    {
      params.reportLine(line);
    }
  }

  return {
    answer: rootAnswer,
    programs: await collectPrograms({
      job: params.job,
      provedPrograms: outcome.value.programs,
      reportLine: params.reportLine,
    }),
    builtCrateMismatch: null,
  };
};

// Holds every choice of the host but those of the caller, so the recipe records what a check runs with.
export const createCheckerProofSystem = (
  host: Pick<ToolHost, 'pathVariable' | 'crateTakerPath' | 'startTool'>,
): ProofSystem =>
{
  return createCargoRattle({
    pythonPath: PYTHON_PATH,
    pathVariable: host.pathVariable,
    containerFolders: null,
    crateTakerPath: host.crateTakerPath,
    startTool: host.startTool,
  });
};

// The prover process: it reads its job from the file, prints one ProverReport to stdout, and answers the exit code.
export const provePackage = async (jobFilePath: string): Promise<number> =>
{
  const job = proverJobSchema.parse(JSON.parse(await readFile(jobFilePath, 'utf8')));
  const report = await proveJob({
    job: job,
    proofSystem: createCheckerProofSystem({
      pathVariable: process.env['PATH'] ?? '',
      crateTakerPath: CRATE_TAKER_PATH,
      startTool: startNativeTool,
    }),
    now: () => Date.now(),
    reportLine: (line) =>
    {
      process.stderr.write(`${line}\n`);
    },
  });

  process.stdout.write(`${JSON.stringify(report)}\n`);

  return 0;
};
