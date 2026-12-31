import type { CheckAnswer } from '@rattlebell/contract/checks';
import type { Result } from '@rattlebell/contract/errors';
import type { ToolHost } from '@rattlebell/proof-system/cargo-rattle';
import type { ProofCrateSource, ProofProjectUnread } from '@rattlebell/proof-system/proof-crate';
import type { ProofProjectFault } from '@rattlebell/proof-system/proof-project';
import type { CrateAnswer, ProjectProver, ProofSystem, ProvedProgram } from '@rattlebell/proof-system/proof-system';

import type { ProverJob, ProverReport } from './prover-job.ts';

import { createReadStream } from 'node:fs';
import { mkdir, readFile, rename } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { packageArchiveRules } from '@rattlebell/archive/rules';
import { unpackArchive } from '@rattlebell/archive/unpack';
import { collectEachResult } from '@rattlebell/contract/errors';
import { parseJsonText } from '@rattlebell/contract/json-text';
import { installedManifestSchema, MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { buildTimedOutAnswer } from '@rattlebell/contract/reported-text';
import { attemptSystemCall } from '@rattlebell/contract/system-call';
import { createCargoRattle, startNativeTool } from '@rattlebell/proof-system/cargo-rattle';
import { checkedRules } from '@rattlebell/proof-system/package/rules';
import { loadProofProject } from '@rattlebell/proof-system/proof-crate';

import { buildAnswerReport, buildNoVerdictReport, buildProvedProgramPath, proverJobSchema } from './prover-job.ts';

// The Python of the image.
const PYTHON_PATH = '/usr/bin/python3';
// The image holds take-crates.py of the proof system here.
export const CRATE_TAKER_PATH = '/opt/rattlebell/take-crates.py';

type JobPackage = ProverJob['packages'][number];

const formatTarball = (version: Pick<JobPackage, 'name' | 'version'>): string =>
{
  return `the tarball of ${version.name} ${version.version}`;
};

const loadUnpackedSource = async (
  jobPackage: JobPackage,
  workFolderPath: string,
): Promise<Result<ProofCrateSource, string>> =>
{
  const tarballText = formatTarball(jobPackage);
  const packageFolderPath = join(workFolderPath, 'packages', jobPackage.name);
  const unpacked = await unpackArchive({
    stream: createReadStream(jobPackage.tarballFilePath),
    archiveFilePath: join(workFolderPath, `${jobPackage.name}.tgz`),
    expectedIntegrity: jobPackage.integrity,
    expectedSizeBytes: null,
    rules: packageArchiveRules,
    targetFolderPath: packageFolderPath,
    validateUnpackedSize: () => Promise.resolve(null),
  });

  if (!unpacked.success)
  {
    return { success: false, error: `${tarballText} was not unpacked: ${unpacked.error.message}` };
  }

  const manifestText = await attemptSystemCall(() => readFile(join(packageFolderPath, MANIFEST_FILE_NAME), 'utf8'));

  if (!manifestText.success)
  {
    return {
      success: false,
      error: `the ${MANIFEST_FILE_NAME} of ${tarballText} could not be read: ${manifestText.error.code}`,
    };
  }

  const manifest = installedManifestSchema.safeParse(parseJsonText(manifestText.value));

  if (!manifest.success)
  {
    return { success: false, error: `${tarballText} holds no valid ${MANIFEST_FILE_NAME}` };
  }

  if (manifest.data.name !== jobPackage.name || manifest.data.version !== jobPackage.version)
  {
    return { success: false, error: `${tarballText} holds ${manifest.data.name} ${manifest.data.version}` };
  }

  return {
    success: true,
    value: { manifest: manifest.data, folderPath: packageFolderPath, rules: checkedRules },
  };
};

const formatUnreadPart = (unread: ProofProjectUnread): string =>
{
  const { manifest } = unread.source;

  switch (unread.part)
  {
    case 'internal-crates':
      return `the internal crates of ${formatTarball(manifest)}`;
    case 'programs':
      return `the programs of ${manifest.name} ${manifest.version}`;
  }
};

const formatProjectFault = (fault: ProofProjectFault | ProofProjectUnread): string =>
{
  switch (fault.kind)
  {
    case 'unread':
      return `${formatUnreadPart(fault)} could not be read: ${fault.code}`;
    case 'package-missing':
      return `${fault.dependentName} depends on ${fault.name}, which the check does not name`;
    case 'cycle':
      return `the packages of the check depend on each other in a cycle: ${fault.names.join(', ')}`;
    case 'package-unreached':
      return `the check names ${fault.name}, which no package of it depends on`;
  }
};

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

// The work folder of the proof system, which holds everything the tool is handed.
export const buildProofFolderPath = (job: Pick<ProverJob, 'workFolderPath'>): string =>
{
  return join(job.workFolderPath, 'proof');
};

export const proveJob = async (params: {
  job: ProverJob;
  proofSystem: ProjectProver;
  now: () => number;
  reportLine: (line: string) => void;
}): Promise<ProverReport> =>
{
  const sources = await collectEachResult(params.job.packages, (jobPackage) =>
  {
    return loadUnpackedSource(jobPackage, params.job.workFolderPath);
  });

  if (!sources.success)
  {
    return buildNoVerdictReport(sources.error);
  }

  const { root: [root] = [], dependencies = [] } = Object.groupBy(sources.value, (source) =>
  {
    return source.manifest.name === params.job.rootName ? 'root' : 'dependencies';
  });

  if (root === undefined)
  {
    throw new Error(`The job names no package ${params.job.rootName}, its root.`);
  }

  const built = await loadProofProject({ root: root, dependencies: dependencies });

  if (built.kind !== 'built')
  {
    return buildNoVerdictReport(formatProjectFault(built));
  }

  const secondsLeft = Math.floor((params.job.proofDeadlineMs - params.now()) / 1000);

  if (secondsLeft < 1)
  {
    return buildAnswerReport(buildTimedOutAnswer(params.job.timeoutSeconds));
  }

  const proofFolderPath = buildProofFolderPath(params.job);

  await mkdir(proofFolderPath);

  const outcome = await params.proofSystem.proveProject({
    project: built.project,
    toolchain: params.job.toolchain,
    workFolderPath: proofFolderPath,
    timeoutSeconds: secondsLeft,
    reportLine: params.reportLine,
    builtCrates: params.job.builtCrates,
  });

  if (!outcome.success)
  {
    return buildNoVerdictReport(outcome.error.message);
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
    takenCrates: outcome.value.takenCrates,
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
