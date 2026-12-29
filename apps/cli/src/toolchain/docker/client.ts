import { createHash, randomUUID } from 'node:crypto';

import type {
  ChildProcessEnd,
  ChildProcessLineReporter,
  ChildProcessTimeout,
  GatheredChildProcess,
} from '@rattlebell/child-process/child-process';
import type { BellError, BellResult } from '@rattlebell/contract/errors';

import type { CompilerCommandText } from '../host.ts';
import type { DockerImageState } from './faults.ts';
import type { DockerMount, DockerMountTarget, DockerMountVolume, DockerRun } from './run.ts';

import { gatherChildProcess, hasSucceeded, runChildProcess } from '@rattlebell/child-process/child-process';
import { runNotingInterrupt, runShielded, stopSignals } from '@rattlebell/child-process/interrupt';
import { collectEachResult } from '@rattlebell/contract/errors';

import { loadRealPath } from '../../lib/file-system.ts';
import {
  dockerProbeOutcomeToError,
  dockerRunOutcomeToEnd,
  dockerTaskOutcomeToError,
  imageProbeOutcomeToState,
  isExecFormatErrorLine,
  isForcedClientExitLine,
} from './faults.ts';
import { DOCKER_PLATFORM, planDockerRun } from './run.ts';

// An engine that starts answers within seconds; one that hangs must not hold the command.
export const DOCKER_PROBE_TIMEOUT_MS = 30_000;

// Docker removes a container within a second or two; a removal the engine does not answer must not outlast the timeout
// of the run it follows by much.
const containerRemovalTimeout: ChildProcessTimeout = { afterMs: 20_000, graceMs: 1000 };

// The place of the docker client on this machine.
export type DockerClientPlace = {
  // The folder it runs in, which only has to exist: every path it gets is absolute. Never one bell makes below another,
  // such as a work folder: Windows starts no process in a folder whose path is longer than about 260 characters.
  folderPath: string;
  env: Record<string, string>;
};

// A command of bell that calls docker, and where.
export type DockerCall = DockerClientPlace & {
  commandText: CompilerCommandText;
  platform: string;
};

type DockerProbe = DockerCall & {
  timeoutMs: number;
};

export type DockerCommand = {
  // The words behind `docker`, such as `volume rm`, which an error names too.
  name: string;
  arguments: string[];
};

// For a command of docker that answers in a few lines.
export const runDockerCommand = (
  params: DockerClientPlace & { timeout: ChildProcessTimeout | null; },
  command: DockerCommand,
): Promise<GatheredChildProcess> =>
{
  return gatherChildProcess({
    command: ['docker', ...command.name.split(' '), ...command.arguments],
    forwardedSignals: stopSignals,
    folderPath: params.folderPath,
    env: params.env,
    timeout: params.timeout,
  });
};

const toProbeTimeout = (timeoutMs: number): ChildProcessTimeout =>
{
  return { afterMs: timeoutMs, graceMs: 1000 };
};

// Optional details for a failure. Ask for the fields alone and never hold up the error for long.
const readDockerInfo = (place: DockerClientPlace, fields: string): Promise<GatheredChildProcess> =>
{
  return runDockerCommand(
    { ...place, timeout: { afterMs: 2000, graceMs: 200 } },
    { name: 'info', arguments: ['--format', fields] },
  );
};

// Only the docker command of Podman knows these fields. A remote engine has a different file system.
export const isLocalRootlessPodman = async (place: DockerClientPlace): Promise<boolean> =>
{
  if (['DOCKER_HOST', 'DOCKER_CONTEXT', 'CONTAINER_HOST', 'CONTAINER_CONNECTION'].some((key) => place.env[key]))
  {
    return false;
  }

  const answer = await readDockerInfo(place, '{{.Host.Security.Rootless}} {{.Host.ServiceIsRemote}}');

  return hasSucceeded(answer.outcome) && answer.outputLines.length === 1
    && answer.outputLines[0]?.trim() === 'true false';
};

export const loadDockerMemory = async (place: DockerClientPlace): Promise<number | null> =>
{
  const first = await readDockerInfo(place, '{{.MemTotal}}');
  // The docker command of Podman exposes the same count under Host. A timeout or another error warrants no retry.
  const answer = first.outcome.kind === 'exited' && first.outcome.exitCode !== 0
      && first.errorLines.some((line) => line.includes("can't evaluate field MemTotal"))
    ? await readDockerInfo(place, '{{.Host.MemTotal}}')
    : first;
  const text = answer.outputLines[0]?.trim() ?? '';

  if (!hasSucceeded(answer.outcome) || answer.outputLines.length !== 1 || !/^[1-9][0-9]*$/u.test(text))
  {
    return null;
  }

  const bytes = Number(text);

  return Number.isSafeInteger(bytes) ? bytes : null;
};

export type DockerEngineProbe = {
  // An engine for Windows containers answers too. Starting another engine cannot fix its mode.
  answered: boolean;
  fault: BellError | null;
};

export const probeDockerEngine = async (params: DockerProbe): Promise<DockerEngineProbe> =>
{
  const probe = await runDockerCommand(
    { folderPath: params.folderPath, env: params.env, timeout: toProbeTimeout(params.timeoutMs) },
    { name: 'version', arguments: ['--format', '{{.Server.Os}}'] },
  );

  const fault = dockerProbeOutcomeToError({
    outcome: probe.outcome,
    outputLines: probe.outputLines,
    commandText: params.commandText,
    platform: params.platform,
  });

  return { answered: hasSucceeded(probe.outcome), fault: fault };
};

// It asks an engine that answered probeDockerEngine before.
export const probeDockerImage = async (params: DockerProbe & { image: string; }): Promise<DockerImageState> =>
{
  const probe = await runDockerCommand(
    { folderPath: params.folderPath, env: params.env, timeout: toProbeTimeout(params.timeoutMs) },
    { name: 'image inspect', arguments: ['--format', '{{.Id}}', params.image] },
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
  const command: DockerCommand = { name: 'pull', arguments: ['--platform', DOCKER_PLATFORM, params.image] };
  const pull = await runDockerCommand(
    { folderPath: params.folderPath, env: params.env, timeout: null },
    command,
  );

  return dockerTaskOutcomeToError({
    ...pull,
    task: 'image-pull',
    dockerCommandName: command.name,
    commandText: params.commandText,
    platform: params.platform,
  });
};

// Some launchers wait for a VM to start, others return as soon as the application opens.
export const openDockerEngine = async (
  params: DockerClientPlace & { command: string[]; timeoutMs: number; },
): Promise<boolean> =>
{
  const outcome = await runChildProcess({
    command: params.command,
    forwardedSignals: stopSignals,
    folderPath: params.folderPath,
    env: params.env,
    onLine: () =>
    {
      // The error of Docker that follows a failure says what to do.
    },
    timeout: toProbeTimeout(params.timeoutMs),
  });

  return hasSucceeded(outcome);
};

const FOLDER_DIGEST_LENGTH = 12;

// Names what Docker keeps for a folder of this machine, such as its container.
export const buildFolderDigest = (folderPath: string): string =>
{
  return createHash('sha256').update(folderPath).digest('hex').slice(0, FOLDER_DIGEST_LENGTH);
};

// A folder or a file of this machine to mount, by any path that leads to it.
type DockerMountPath = DockerMountTarget & {
  kind: 'path';
  path: string;
};

// Docker Desktop shares a folder or a file by its real path, so the mount of one names that as its source.
export const loadMounts = (entries: (DockerMountPath | DockerMountVolume)[]): Promise<BellResult<DockerMount[]>> =>
{
  return collectEachResult(entries, async (entry): Promise<BellResult<DockerMount>> =>
  {
    if (entry.kind === 'volume')
    {
      return { success: true, value: entry };
    }

    const source = await loadRealPath(entry.path);

    if (!source.success)
    {
      return source;
    }

    return {
      success: true,
      value: {
        kind: 'bind',
        sourcePath: source.value,
        containerPath: entry.containerPath,
        isReadOnly: entry.isReadOnly,
      },
    };
  });
};

// Removes the container of the name, if one stands, running or not, and also once the work was interrupted. A removal that
// fails is reported and stops nothing: a run that follows it ends with the refusal of Docker, which names the container.
// Answers whether an interrupt has come.
export const removeDockerContainer = (
  params: DockerClientPlace & { containerName: string; onLine: ChildProcessLineReporter; },
): Promise<boolean> =>
{
  // The docker client may catch the signal and exit with a code of its own, so its outcome does not show it.
  return runNotingInterrupt(async (hasInterruptCome) =>
  {
    const removal = await runShielded(() =>
    {
      return runDockerCommand(
        { folderPath: params.folderPath, env: params.env, timeout: containerRemovalTimeout },
        { name: 'rm', arguments: ['--force', params.containerName] },
      );
    });

    if (!hasSucceeded(removal.outcome))
    {
      for (const line of removal.errorLines)
      {
        params.onLine('stderr', line);
      }
    }

    return hasInterruptCome();
  });
};

// Runs the container to its end and reports each line. A container outlives a docker client that a signal or a forced
// exit ended, so it is removed then; after a client that saw the end of its container, also within the grace of the
// timeout, its name may already belong to the container of another bell.
export const runDockerContainer = async (
  params: DockerCall & {
    // A run that shares no work with another leaves the name out and gets one of its own.
    run: Omit<DockerRun, 'containerName'> & { containerName?: string; };
    timeout: ChildProcessTimeout | null;
    onLine: ChildProcessLineReporter;
  },
): Promise<BellResult<ChildProcessEnd>> =>
{
  const containerName = params.run.containerName ?? `rattlebell-${randomUUID()}`;
  const removeOwnContainer = (): Promise<boolean> =>
  {
    return removeDockerContainer({ ...params, containerName: containerName });
  };

  // An explicit name stands for work only one container at a time may do. Take it from a container
  // another bell still runs, whose run ends by it.
  if (params.run.containerName !== undefined && await removeOwnContainer())
  {
    return { success: true, value: { kind: 'killed', signal: 'SIGINT' } };
  }

  const [containerProgramPath = ''] = params.run.command;
  let hasExecFormatError = false;
  let hasForcedClientExit = false;
  const outcome = await runChildProcess({
    command: planDockerRun({ ...params.run, containerName: containerName }),
    forwardedSignals: stopSignals,
    folderPath: params.folderPath,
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
    await removeOwnContainer();
  }

  return dockerRunOutcomeToEnd({
    outcome: outcome,
    hasExecFormatError: hasExecFormatError,
    hasForcedClientExit: hasForcedClientExit,
    commandText: params.commandText,
    platform: params.platform,
  });
};
