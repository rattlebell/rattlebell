import type {
  ChildProcessEnd,
  ChildProcessLineReporter,
  ChildProcessOutcome,
  ChildProcessTimeout,
} from '@rattlebell/child-process/child-process';
import type { BellError, BellResult } from '@rattlebell/contract/errors';

import type { CompilerCommandText } from '../host.ts';
import type { DockerImageState } from './faults.ts';
import type { DockerMount, DockerRun } from './run.ts';

import { hasSucceeded, runChildProcess } from '@rattlebell/child-process/child-process';
import { collectEachResult } from '@rattlebell/contract/errors';

import { loadRealPath } from '../../lib/file-system.ts';
import {
  dockerProbeOutcomeToError,
  dockerRunOutcomeToEnd,
  imageProbeOutcomeToState,
  imagePullOutcomeToError,
  isExecFormatErrorLine,
  isForcedClientExitLine,
} from './faults.ts';
import { DOCKER_PLATFORM, planDockerRun } from './run.ts';

// An engine that starts answers within seconds; one that hangs must not hold the command.
export const DOCKER_PROBE_TIMEOUT_MS = 30_000;

// macOS answers as soon as it started the app, long before its engine runs.
const dockerOpeningTimeout: ChildProcessTimeout = { afterMs: 30_000, graceMs: 1000 };

// Docker removes a container within a second or two; a removal the engine does not answer must not outlast the timeout
// of the run it follows by much.
const containerRemovalTimeout: ChildProcessTimeout = { afterMs: 20_000, graceMs: 1000 };

// A command of bell that calls docker, and where.
export type DockerCall = {
  commandText: CompilerCommandText;
  platform: string;
  folderPath: string;
  env: Record<string, string>;
};

type DockerProbe = DockerCall & {
  timeoutMs: number;
};

type DockerCommandEnd = {
  outcome: ChildProcessOutcome;
  // What the docker client wrote on stderr.
  errorLines: string[];
};

// For a command of docker whose stdout tells nothing.
const runDockerCommand = async (
  params: { folderPath: string; env: Record<string, string>; timeout: ChildProcessTimeout | null; },
  dockerArguments: string[],
): Promise<DockerCommandEnd> =>
{
  const errorLines: string[] = [];
  const outcome = await runChildProcess({
    command: ['docker', ...dockerArguments],
    folderPath: params.folderPath,
    env: params.env,
    onLine: (stream, line) =>
    {
      if (stream === 'stderr')
      {
        errorLines.push(line);
      }
    },
    timeout: params.timeout,
  });

  return { outcome: outcome, errorLines: errorLines };
};

const toProbeTimeout = (timeoutMs: number): ChildProcessTimeout =>
{
  return { afterMs: timeoutMs, graceMs: 1000 };
};

// Null when `docker` is on the PATH and its engine answers.
export const findDockerFault = async (params: DockerProbe): Promise<BellError | null> =>
{
  const probe = await runDockerCommand(
    { folderPath: params.folderPath, env: params.env, timeout: toProbeTimeout(params.timeoutMs) },
    ['version', '--format', '{{.Server.Version}}'],
  );

  return dockerProbeOutcomeToError({
    outcome: probe.outcome,
    commandText: params.commandText,
    platform: params.platform,
  });
};

// It asks an engine that answered findDockerFault before.
export const probeDockerImage = async (params: DockerProbe & { image: string; }): Promise<DockerImageState> =>
{
  const probe = await runDockerCommand(
    { folderPath: params.folderPath, env: params.env, timeout: toProbeTimeout(params.timeoutMs) },
    ['image', 'inspect', '--format', '{{.Id}}', params.image],
  );

  return imageProbeOutcomeToState({
    outcome: probe.outcome,
    commandText: params.commandText,
    platform: params.platform,
  });
};

// Null once the image is on the machine. It has no timeout, since only the network says how long the download takes.
export const pullDockerImage = async (params: DockerCall & { image: string; }): Promise<BellError | null> =>
{
  const pull = await runDockerCommand(
    { folderPath: params.folderPath, env: params.env, timeout: null },
    ['pull', '--platform', DOCKER_PLATFORM, params.image],
  );

  return imagePullOutcomeToError({
    ...pull,
    commandText: params.commandText,
    platform: params.platform,
  });
};

// Opens Docker Desktop on macOS; answers false when the system could not.
export const openDockerDesktop = async (params: {
  folderPath: string;
  env: Record<string, string>;
}): Promise<boolean> =>
{
  const outcome = await runChildProcess({
    command: ['open', '-a', 'Docker'],
    folderPath: params.folderPath,
    env: params.env,
    onLine: () =>
    {
      // The error of Docker that follows a failure says what to do.
    },
    timeout: dockerOpeningTimeout,
  });

  return hasSucceeded(outcome);
};

// Each folder or file stands in the container at its path on the host, which the command and the output name. Docker
// Desktop shares both by their real path, so each mount names that as its source.
export const loadBindMounts = (
  entries: { path: string; isReadOnly: boolean; }[],
): Promise<BellResult<DockerMount[]>> =>
{
  return collectEachResult(entries, async (entry): Promise<BellResult<DockerMount>> =>
  {
    const source = await loadRealPath(entry.path);

    if (!source.success)
    {
      return source;
    }

    return {
      success: true,
      value: { source: source.value, containerPath: entry.path, isReadOnly: entry.isReadOnly },
    };
  });
};

// Ends the container that has the name of the run, if one does. A removal that fails is reported and stops nothing: a
// run that follows it ends with the refusal of Docker, which names the container. Answers whether a SIGINT reached bell
// meanwhile.
export const removeDockerContainer = async (params: {
  run: DockerRun;
  env: Record<string, string>;
  onLine: ChildProcessLineReporter;
}): Promise<boolean> =>
{
  let interrupted = false;

  // The docker client may catch the SIGINT and exit with a code of its own, so its outcome does not show it.
  const noteInterrupt = (): void =>
  {
    interrupted = true;
  };

  process.on('SIGINT', noteInterrupt);

  try
  {
    const removal = await runDockerCommand(
      { folderPath: params.run.folderPath, env: params.env, timeout: containerRemovalTimeout },
      ['rm', '--force', params.run.containerName],
    );

    if (!hasSucceeded(removal.outcome))
    {
      for (const line of removal.errorLines)
      {
        params.onLine('stderr', line);
      }
    }
  }
  finally
  {
    process.removeListener('SIGINT', noteInterrupt);
  }

  return interrupted;
};

// Runs the container to its end and reports each line. A container outlives a docker client that a signal or a forced
// exit ended, so it is removed then; after a client that saw the end of its container, also within the grace of the
// timeout, its name may already belong to the container of another bell.
export const runDockerContainer = async (params: {
  run: DockerRun;
  commandText: CompilerCommandText;
  platform: string;
  env: Record<string, string>;
  timeout: ChildProcessTimeout | null;
  onLine: ChildProcessLineReporter;
}): Promise<BellResult<ChildProcessEnd>> =>
{
  // The new run takes the name on purpose, also from a container another bell still runs, whose run ends by it: the
  // name stands for work only one container at a time may do.
  const interrupted = await removeDockerContainer(params);

  if (interrupted)
  {
    return { success: true, value: { kind: 'killed', signal: 'SIGINT' } };
  }

  const [containerProgramPath = ''] = params.run.command;
  let hasExecFormatError = false;
  let hasForcedClientExit = false;
  const outcome = await runChildProcess({
    command: planDockerRun(params.run),
    folderPath: params.run.folderPath,
    env: params.env,
    onLine: (stream, line) =>
    {
      if (stream === 'stderr' && isExecFormatErrorLine(line, containerProgramPath))
      {
        hasExecFormatError = true;
      }

      if (stream === 'stderr' && isForcedClientExitLine(line))
      {
        hasForcedClientExit = true;
      }

      params.onLine(stream, line);
    },
    timeout: params.timeout,
  });

  if (
    hasForcedClientExit
    || outcome.kind === 'killed'
    || (outcome.kind === 'timed-out' && outcome.exitCode === null)
  )
  {
    await removeDockerContainer(params);
  }

  return dockerRunOutcomeToEnd({
    outcome: outcome,
    hasExecFormatError: hasExecFormatError,
    hasForcedClientExit: hasForcedClientExit,
    commandText: params.commandText,
    platform: params.platform,
  });
};
