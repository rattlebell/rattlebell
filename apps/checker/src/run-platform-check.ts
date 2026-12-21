import type { ChildProcessOutcome, ChildProcessTimeout } from '@rattlebell/child-process/child-process';
import type { RegistryClient } from '@rattlebell/contract/client';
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

import { buildUndecidedAnswer, parseCheckCommandOutput, toPlatformCheckResultDocument } from './check-answer.ts';
import { getCheckBudgetSeconds, getCheckerCommandTimeout, getPlatformCheckDeadlineMs } from './check-deadline.ts';
import { buildCheckProjectFiles } from './check-project.ts';
import { buildCheckerHomePaths } from './checker-user.ts';
import { formatErrorCause } from './error-cause.ts';
import { startRegistryOrigin } from './registry-origin.ts';

// One command of bell as the checker user; onStderrLine takes each line of its stderr.
export type RunCheckerCommand = (params: {
  command: string[];
  folderPath: string;
  registryUrl: string | null;
  timeout: ChildProcessTimeout;
  onStderrLine: (line: string) => void;
}) => Promise<CheckerCommandRun>;

export type PlatformCheckRunEnd = 'result-saved' | 'result-not-saved';

type PlatformCheckRunParams = {
  environment: CheckerEnvironment;
  startedAtMs: number;
  storage: PlatformCheckStorage;
  registryClient: RegistryClient;
  // The fetch with which the registry origin forwards the routes of the API to the registry.
  fetch: typeof fetch;
  checkerUser: CheckerUser;
  runCheckerCommand: RunCheckerCommand;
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
  if (check.name !== environment.name || check.version !== environment.version || check.rattle !== environment.rattle)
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
  user: CheckerUser;
}): Promise<string | null> =>
{
  const paths = buildCheckerHomePaths(params.user.home);
  const files = buildCheckProjectFiles(params.check).map((file) =>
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

  const run = await params.run.runCheckerCommand({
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

const formatRegistryOriginFailure = (failure: RegistryOriginFailure): Record<string, string> =>
{
  switch (failure.kind)
  {
    case 'archive-failed':
      return { failure: failure.kind, key: failure.key, reason: failure.reason };
    case 'upstream-failed':
      return { failure: failure.kind, path: failure.path, reason: failure.reason };
  }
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
      params.run.log('registry-origin-failed', formatRegistryOriginFailure(failure));
    },
  });

  try
  {
    const installs: BellCommand[] = [
      { arguments: ['toolchain', 'install', params.run.environment.rattle, '--json'], registryUrl: origin.url },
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
        return `${formatBellCommand(install)} ${formatChildProcessOutcome(installed.run.end)}`;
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

  // bell check exits 1 for a refused package too, so any exit code leaves its output to read.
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
  const check = await params.registryClient.packages.getPlatformCheck({
    name: params.environment.name,
    version: params.environment.version,
    rattle: params.environment.rattle,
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

  const projectFault = await createCheckerProject({ check: check.value, user: params.checkerUser });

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

  return toPlatformCheckResultDocument({ check: check.value, output: commands.output });
};

// Decides the answer of the check and saves it; result-not-saved is the one end that exits 1.
export const runPlatformCheck = async (params: PlatformCheckRunParams): Promise<PlatformCheckRunEnd> =>
{
  const answer = await decidePlatformCheckAnswer(params);

  if (answer.reason === null)
  {
    params.log('check-answered', { state: answer.document.state });
  }
  else
  {
    params.log('check-undecided', { reason: answer.reason });
  }

  const saved = await params.storage.saveResultDocument(answer.document);

  if (saved.kind === 'failed')
  {
    params.log('result-not-saved', { reason: saved.reason });

    return 'result-not-saved';
  }

  params.log('result-saved', { state: answer.document.state });

  return 'result-saved';
};
