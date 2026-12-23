import type { ChildProcessOutcome } from '@rattlebell/child-process/child-process';
import type { PackageName } from '@rattlebell/contract/names';
import type { PlatformCheck } from '@rattlebell/contract/platform-checks';

import type { CheckCommandOutput, PlatformCheckAnswer } from './check-answer.ts';
import type { CheckerEnvironment } from './checker-environment.ts';
import type { CheckerLog } from './checker-log.ts';
import type { CheckerCommandRun, CheckerUser } from './checker-user.ts';
import type { PlatformCheckStorage } from './platform-check-storage.ts';
import type { RegistryOriginFailure } from './registry-origin.ts';

import { chown, mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import { formatChildProcessOutcome } from '@rattlebell/child-process/child-process';
import { createRegistryClient } from '@rattlebell/contract/client';
import { commandJsonDocumentSchema } from '@rattlebell/contract/command-json';
import { isSameToolchain } from '@rattlebell/contract/toolchains';

import { buildUndecidedAnswer, parseCheckCommandOutput, toPlatformCheckAnswer } from './check-answer.ts';
import { getCheckBudgetSeconds, getCheckerCommandTimeout, getPlatformCheckDeadlineMs } from './check-deadline.ts';
import { buildCheckProjectFiles, findCheckProjectRootName } from './check-project.ts';
import { buildCheckerHomePaths, runAsCheckerUser } from './checker-user.ts';
import { formatErrorCause } from './error-cause.ts';
import { startRegistryOrigin } from './registry-origin.ts';

export type PlatformCheckRunEnd = 'result-saved' | 'result-not-saved';

type PlatformCheckRunParams = {
  environment: CheckerEnvironment;
  startedAtMs: number;
  storage: PlatformCheckStorage;
  // The fetch of the registry client, and the one with which the registry origin forwards the routes of the API to the
  // registry.
  fetch: typeof fetch;
  checkerUser: CheckerUser;
  // The PATH of the commands of the checker user, which finds bell.
  pathVariable: string;
  endCheckerProcesses: () => Promise<ChildProcessOutcome>;
  now: () => number;
  log: CheckerLog;
};

type BellCommandsOutcomeOutput = {
  kind: 'output';
  output: CheckCommandOutput;
};

type BellCommandsOutcomeFailed = {
  kind: 'failed';
  reason: string;
};

type BellCommandsOutcome = BellCommandsOutcomeOutput | BellCommandsOutcomeFailed;

type BellCommand = {
  // The words after bell, which the log names the command by.
  arguments: string[];
  registryUrl: string | null;
};

const BELL_EXECUTABLE = 'bell';

const formatBellCommand = (command: BellCommand): string =>
{
  return [BELL_EXECUTABLE, ...command.arguments].join(' ');
};

const findCheckMismatch = (check: PlatformCheck, environment: CheckerEnvironment): string | null =>
{
  if (
    check.name !== environment.name
    || check.version !== environment.version
    || !isSameToolchain(check, environment)
  )
  {
    return 'the registry answered a check of another version or toolchain';
  }

  if (check.state !== 'pending')
  {
    return `the check is ${check.state}, not pending`;
  }

  return null;
};

// The folders the checker user writes to, owned by that user: the project with its files, and its temporary folder.
const createCheckerProject = async (params: {
  check: PlatformCheck;
  rootName: PackageName;
  user: CheckerUser;
}): Promise<string | null> =>
{
  const paths = buildCheckerHomePaths(params.user.home);
  const files = buildCheckProjectFiles({ check: params.check, rootName: params.rootName }).map((file) =>
  {
    return { path: `${paths.projectFolderPath}/${file.relativePath}`, text: file.text };
  });
  const folderPaths = [
    ...new Set([paths.temporaryFolderPath, paths.projectFolderPath, ...files.map((file) => dirname(file.path))]),
  ];

  try
  {
    for (const folderPath of folderPaths)
    {
      await mkdir(folderPath, { recursive: true });
    }

    for (const file of files)
    {
      await writeFile(file.path, file.text);
    }

    for (const ownedPath of [...folderPaths, ...files.map((file) => file.path)])
    {
      await chown(ownedPath, params.user.uid, params.user.gid);
    }

    return null;
  }
  catch (e)
  {
    return `the project could not be written: ${formatErrorCause(e)}`;
  }
};

type BellCommandRunRan = {
  kind: 'ran';
  run: CheckerCommandRun;
};

type BellCommandRunSkipped = {
  kind: 'skipped';
  reason: string;
};

type BellCommandRun = BellCommandRunRan | BellCommandRunSkipped;

// Runs one command under the hard stop, and skips it once the hard stop leaves it no time.
const runBellCommand = async (params: {
  run: PlatformCheckRunParams;
  deadlineMs: number;
  command: BellCommand;
}): Promise<BellCommandRun> =>
{
  const commandText = formatBellCommand(params.command);
  const timeout = getCheckerCommandTimeout({ deadlineMs: params.deadlineMs, nowMs: params.run.now() });

  if (timeout === null)
  {
    return { kind: 'skipped', reason: `the hard stop passed before ${commandText}` };
  }

  const run = await runAsCheckerUser({
    user: params.run.checkerUser,
    pathVariable: params.run.pathVariable,
    command: [BELL_EXECUTABLE, ...params.command.arguments],
    folderPath: buildCheckerHomePaths(params.run.checkerUser.home).projectFolderPath,
    registryUrl: params.command.registryUrl,
    timeout: timeout,
    onStderrLine: (line) =>
    {
      params.run.log('command-stderr', { command: commandText, line: line });
    },
  });

  params.run.log('command-ended', { command: commandText, outcome: formatChildProcessOutcome(run.end) });

  return { kind: 'ran', run: run };
};

const registryOriginFailureToLogFacts = (failure: RegistryOriginFailure): Record<string, string> =>
{
  switch (failure.kind)
  {
    case 'archive-failed':
      return { failure: failure.kind, key: failure.key, reason: failure.reason };
    case 'upstream-failed':
      return { failure: failure.kind, path: failure.path, reason: failure.reason };
  }
};

// The code of the error a command wrote to its --json stdout, so a failed install names why, not only its exit code;
// null for a stdout the runner could not read, held no one JSON line, or whose line was no failed --json document.
const findCommandErrorCode = (stdoutLines: string[] | null): string | null =>
{
  if (stdoutLines === null || stdoutLines.length !== 1)
  {
    return null;
  }

  const [line] = stdoutLines;

  let json: unknown;

  try
  {
    json = JSON.parse(line ?? '');
  }
  catch
  {
    return null;
  }

  const document = commandJsonDocumentSchema.safeParse(json);

  if (!document.success || document.data.ok)
  {
    return null;
  }

  return document.data.error.code;
};

// Names a failed install by its outcome and, where its --json stdout carries one, the error code it ended with.
const formatInstallFault = (install: BellCommand, run: CheckerCommandRun): string =>
{
  const outcome = `${formatBellCommand(install)} ${formatChildProcessOutcome(run.end)}`;
  const errorCode = findCommandErrorCode(run.stdoutLines);

  return errorCode === null ? outcome : `${outcome} with the error ${errorCode}`;
};

// The two installs against the registry origin, which closes before the build starts.
const runInstalls = async (params: {
  run: PlatformCheckRunParams;
  deadlineMs: number;
}): Promise<string | null> =>
{
  const origin = await startRegistryOrigin({
    loadRegistryObject: params.run.storage.loadRegistryObject,
    registryUrl: params.run.environment.registryUrl,
    fetch: params.run.fetch,
    reportFailure: (failure) =>
    {
      params.run.log('registry-origin-failed', registryOriginFailureToLogFacts(failure));
    },
  });

  try
  {
    const installs: BellCommand[] = [
      {
        arguments: ['toolchain', 'install', params.run.environment.rattle, '--proof-kit', '--json'],
        registryUrl: origin.url,
      },
      { arguments: ['install', '--json'], registryUrl: origin.url },
    ];

    for (const install of installs)
    {
      const installed = await runBellCommand({ run: params.run, deadlineMs: params.deadlineMs, command: install });

      if (installed.kind === 'skipped')
      {
        return installed.reason;
      }

      if (installed.run.end.kind !== 'exited' || installed.run.end.exitCode !== 0)
      {
        return formatInstallFault(install, installed.run);
      }
    }

    return null;
  }
  finally
  {
    await origin.close();
  }
};

const runBellCommands = async (params: {
  run: PlatformCheckRunParams;
  deadlineMs: number;
}): Promise<BellCommandsOutcome> =>
{
  const installFault = await runInstalls(params);

  if (installFault !== null)
  {
    return { kind: 'failed', reason: installFault };
  }

  const budgetSeconds = getCheckBudgetSeconds({ deadlineMs: params.deadlineMs, nowMs: params.run.now() });

  if (budgetSeconds === null)
  {
    return { kind: 'failed', reason: 'the deadline leaves bell check less than one second' };
  }

  const check: BellCommand = {
    arguments: ['check', '--json', '--timeout', String(budgetSeconds)],
    registryUrl: null,
  };
  const checked = await runBellCommand({ run: params.run, deadlineMs: params.deadlineMs, command: check });

  if (checked.kind === 'skipped')
  {
    return { kind: 'failed', reason: checked.reason };
  }

  // bell check exits 2 for a refused package and 3 for an undecided one, so any exit code leaves its output to read.
  if (checked.run.end.kind !== 'exited')
  {
    return { kind: 'failed', reason: `${formatBellCommand(check)} ${formatChildProcessOutcome(checked.run.end)}` };
  }

  return { kind: 'output', output: parseCheckCommandOutput(checked.run.stdoutLines) };
};

// Steps 3 to 9 of a run: every failure answers undecided with its reason.
const decidePlatformCheckAnswer = async (params: PlatformCheckRunParams): Promise<PlatformCheckAnswer> =>
{
  const deadlineMs = getPlatformCheckDeadlineMs({
    startedAtMs: params.startedAtMs,
    timeoutSeconds: params.environment.timeoutSeconds,
  });
  const registryClient = createRegistryClient({
    baseUrl: params.environment.registryUrl,
    fetch: params.fetch,
    token: null,
  });
  const check = await registryClient.packages.getPlatformCheck({
    name: params.environment.name,
    version: params.environment.version,
    rattle: params.environment.rattle,
    target: params.environment.target,
  });

  if (!check.success)
  {
    return buildUndecidedAnswer(
      params.environment,
      `the registry answered the check with the error ${check.error.code}`,
    );
  }

  const mismatch = findCheckMismatch(check.value, params.environment);

  if (mismatch !== null)
  {
    return buildUndecidedAnswer(params.environment, mismatch);
  }

  const rootName = findCheckProjectRootName(check.value);
  const projectFault = await createCheckerProject({
    check: check.value,
    rootName: rootName,
    user: params.checkerUser,
  });

  if (projectFault !== null)
  {
    return buildUndecidedAnswer(params.environment, projectFault);
  }

  const commands = await runBellCommands({ run: params, deadlineMs: deadlineMs });
  // Every command of the checker user has ended, but a process it started may live on, such as the Bazel server.
  const processesEnd = await params.endCheckerProcesses();

  if (processesEnd.kind !== 'exited' || processesEnd.exitCode !== 0)
  {
    return buildUndecidedAnswer(
      params.environment,
      `the end of the processes of the checker user ${formatChildProcessOutcome(processesEnd)}`,
    );
  }

  if (commands.kind === 'failed')
  {
    return buildUndecidedAnswer(params.environment, commands.reason);
  }

  return toPlatformCheckAnswer({ check: check.value, rootName: rootName, output: commands.output });
};

const logPlatformCheckAnswer = (answer: PlatformCheckAnswer, log: CheckerLog): void =>
{
  switch (answer.kind)
  {
    case 'decided':
      log('check-answered', { state: answer.document.state });

      return;
    case 'undecided':
      log('check-undecided', { reason: answer.reason });

      return;
  }
};

// Decides the answer of the check and saves it; result-not-saved is the one end that exits 1.
export const runPlatformCheck = async (params: PlatformCheckRunParams): Promise<PlatformCheckRunEnd> =>
{
  const answer = await decidePlatformCheckAnswer(params);

  logPlatformCheckAnswer(answer, params.log);

  const saved = await params.storage.saveResultDocument(answer.document);

  if (saved.kind === 'failed')
  {
    params.log('result-not-saved', { reason: saved.reason });

    return 'result-not-saved';
  }

  params.log('result-saved', { state: answer.document.state });

  return 'result-saved';
};
