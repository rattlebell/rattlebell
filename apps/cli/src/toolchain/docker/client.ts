import type {
  ChildProcessEnd,
  ChildProcessLineReporter,
  ChildProcessTimeout,
} from '@rattlebell/child-process/child-process';
import type { BellError, BellResult } from '@rattlebell/contract/errors';

import type { CompilerCommandText } from '../host.ts';
import type { DockerRunFailedCode } from './faults.ts';
import type { DockerMount, DockerRun } from './run.ts';

import { runChildProcess } from '@rattlebell/child-process/child-process';

import { loadRealPath } from '../../lib/file-system.ts';
import {
  dockerProbeOutcomeToError,
  dockerRunOutcomeToEnd,
  isExecFormatErrorLine,
  isForcedClientExitLine,
} from './faults.ts';
import { planDockerRun } from './run.ts';

// Docker removes a container within a second or two; a removal the engine does not answer must not outlast the timeout
// of the run it follows by much.
const containerRemovalTimeout: ChildProcessTimeout = { afterMs: 20_000, graceMs: 1000 };

// Null when `docker` is on the PATH and its engine answers.
export const findDockerFault = async (params: {
  commandText: CompilerCommandText;
  folderPath: string;
  env: Record<string, string>;
  timeout: ChildProcessTimeout | null;
}): Promise<BellError | null> =>
{
  const outcome = await runChildProcess({
    command: ['docker', 'version', '--format', '{{.Server.Version}}'],
    folderPath: params.folderPath,
    env: params.env,
    onLine: () =>
    {
      // The probe answers only through its exit code.
    },
    timeout: params.timeout,
  });

  return dockerProbeOutcomeToError(outcome, params.commandText);
};

// Docker Desktop shares folders by their real path, so each mount names that as its source and keeps the path the
// commands of a plan name.
export const loadBindMounts = async (
  folders: { hostPath: string; containerPath: string; isReadOnly: boolean; }[],
): Promise<BellResult<DockerMount[]>> =>
{
  const mounts: DockerMount[] = [];

  for (const folder of folders)
  {
    const source = await loadRealPath(folder.hostPath);

    if (!source.success)
    {
      return source;
    }

    mounts.push({
      kind: 'bind',
      source: source.value,
      containerPath: folder.containerPath,
      isReadOnly: folder.isReadOnly,
    });
  }

  return { success: true, value: mounts };
};

// Ends the container of the name, if one runs. A removal that fails is reported and stops nothing: a run that follows it
// ends with the refusal of Docker, which names the container. Answers whether a SIGINT reached bell meanwhile.
const removeDockerContainer = async (params: {
  containerName: string;
  folderPath: string;
  env: Record<string, string>;
  onLine: ChildProcessLineReporter;
}): Promise<boolean> =>
{
  const errorLines: string[] = [];
  let interrupted = false;

  // The docker client may catch the SIGINT and exit with a code of its own, so its outcome does not show it.
  const noteInterrupt = (): void =>
  {
    interrupted = true;
  };

  process.on('SIGINT', noteInterrupt);

  try
  {
    const outcome = await runChildProcess({
      command: ['docker', 'rm', '--force', params.containerName],
      folderPath: params.folderPath,
      env: params.env,
      onLine: (stream, line) =>
      {
        if (stream === 'stderr')
        {
          errorLines.push(line);
        }
      },
      timeout: containerRemovalTimeout,
    });

    if (outcome.kind !== 'exited' || outcome.exitCode !== 0)
    {
      for (const line of errorLines)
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
  // The program the container runs, in the middle of a sentence of an error.
  programText: string;
  platform: string;
  runFailedCode: DockerRunFailedCode;
  env: Record<string, string>;
  timeout: ChildProcessTimeout | null;
  onLine: ChildProcessLineReporter;
}): Promise<BellResult<ChildProcessEnd>> =>
{
  const removeNamedContainer = async (): Promise<boolean> =>
  {
    if (params.run.containerName === null)
    {
      return false;
    }

    return removeDockerContainer({
      containerName: params.run.containerName,
      folderPath: params.run.folderPath,
      env: params.env,
      onLine: params.onLine,
    });
  };

  // The new run takes the name on purpose, also from a container another bell still runs, whose run ends by it: the
  // name stands for work only one container at a time may do.
  const interrupted = await removeNamedContainer();

  if (interrupted)
  {
    return { success: true, value: { kind: 'killed', signal: 'SIGINT' } };
  }

  let hasExecFormatError = false;
  let hasForcedClientExit = false;
  const outcome = await runChildProcess({
    command: planDockerRun(params.run),
    folderPath: params.run.folderPath,
    env: params.env,
    onLine: (stream, line) =>
    {
      if (stream === 'stderr' && isExecFormatErrorLine(line))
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
    await removeNamedContainer();
  }

  return dockerRunOutcomeToEnd({
    outcome: outcome,
    hasExecFormatError: hasExecFormatError,
    hasForcedClientExit: hasForcedClientExit,
    commandText: params.commandText,
    programText: params.programText,
    platform: params.platform,
    runFailedCode: params.runFailedCode,
  });
};
