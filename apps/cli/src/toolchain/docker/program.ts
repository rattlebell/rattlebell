import type { UnboundedProcessEnd } from '@rattlebell/child-process/foreground-process';
import type { BellResult } from '@rattlebell/contract/errors';

import type { CompilerCommandText, HostUser, ImagePull } from '../host.ts';
import type { StartProgram } from '../program-start.ts';
import type { RelayedPort } from './port-relay.ts';
import type { DockerReach, DockerRun } from './run.ts';

import { randomUUID } from 'node:crypto';

import { hasSucceeded, runChildProcess } from '@rattlebell/child-process/child-process';

import { loadBindMounts, removeDockerContainer } from './client.ts';
import { buildDockerUnavailableError, findUnansweredRunError } from './faults.ts';
import { startPortRelay } from './port-relay.ts';
import { LAUNCHER_PORT, launcherScript } from './program-launcher.ts';
import { planDockerRun } from './run.ts';

// The home folder of the program, and the one folder beside its own it can write to.
const HOME_FOLDER_PATH = '/tmp';

// The name by which a program in the container reaches this machine; Docker Desktop knows it by itself.
const HOST_ENTRY = 'host.docker.internal:host-gateway';

const PORT_LOOKUP_TIMEOUT = { afterMs: 5000, graceMs: 1000 };

const machineVariableNames = [
  'PATH',
  'HOME',
  'TMPDIR',
  'SHELL',
  'PWD',
  'OLDPWD',
  'SHLVL',
  'USER',
  'LOGNAME',
  '_',
];

const machineVariablePrefixes = ['SSH_', 'DOCKER_', 'XPC_', '__CF'];

// The variables that mean the same in the container, and none that describes this machine.
export const listProgramVariableNames = (env: Record<string, string>): string[] =>
{
  return Object.keys(env).filter((name) =>
  {
    return !machineVariableNames.includes(name) && !machineVariablePrefixes.some((prefix) => name.startsWith(prefix));
  });
};

type DockerProgram = {
  image: string;
  imagePull: ImagePull;
  // In the image.
  pythonPath: string;
  user: HostUser;
  // Mounted writable at its own path; the program runs in it.
  folderPath: string;
  // Mounted read-only at its own path, anywhere on this machine.
  programPath: string;
  programArguments: string[];
  // Of the docker client, which hands the variables of listProgramVariableNames on.
  env: Record<string, string>;
  stdin: DockerReach['stdin'];
};

export const planDockerProgram = (
  program: DockerProgram,
  container: Pick<DockerRun, 'containerName' | 'mounts'>,
): DockerRun =>
{
  return {
    image: program.image,
    imagePull: program.imagePull,
    containerName: container.containerName,
    user: program.user,
    env: { HOME: HOME_FOLDER_PATH },
    folderPath: program.folderPath,
    mounts: container.mounts,
    reach: {
      network: 'bridge',
      publishedPorts: [LAUNCHER_PORT],
      addedHosts: [HOST_ENTRY],
      // A folder in memory would hide the folder of the run at the same path.
      memoryFolderPaths: program.folderPath === HOME_FOLDER_PATH ? [] : [HOME_FOLDER_PATH],
      passedVariableNames: listProgramVariableNames(program.env),
      stdin: program.stdin,
    },
    // -I, so no variable of the shell and no file of the project changes the launcher.
    command: [
      program.pythonPath,
      '-I',
      '-c',
      launcherScript,
      String(LAUNCHER_PORT),
      program.programPath,
      ...program.programArguments,
    ],
  };
};

const PUBLISHED_ADDRESS_EXPRESSION = /^127\.0\.0\.1:(\d+)$/u;

const findPublishedPort = async (run: DockerRun, env: Record<string, string>): Promise<number | null> =>
{
  const lines: string[] = [];
  const outcome = await runChildProcess({
    command: ['docker', 'port', run.containerName, `${LAUNCHER_PORT}/tcp`],
    folderPath: run.folderPath,
    env: env,
    onLine: (_, line) =>
    {
      lines.push(line);
    },
    timeout: PORT_LOOKUP_TIMEOUT,
  });

  if (!hasSucceeded(outcome))
  {
    return null;
  }

  const port = lines.map((line) => PUBLISHED_ADDRESS_EXPRESSION.exec(line)?.[1]).find((text) => text !== undefined);

  return port === undefined ? null : Number(port);
};

// Runs a program for x86-64 Linux in a container on the network, and each port it listens on, also on 127.0.0.1 alone,
// on 127.0.0.1 of this machine.
export const runDockerProgram = async (
  params: DockerProgram & {
    commandText: CompilerCommandText;
    // Of this machine.
    platform: string;
    startProgram: StartProgram;
    reportPort: (port: RelayedPort) => void;
  },
): Promise<BellResult<UnboundedProcessEnd>> =>
{
  const mounts = await loadBindMounts([
    { path: params.folderPath, isReadOnly: false },
    { path: params.programPath, isReadOnly: true },
  ]);

  if (!mounts.success)
  {
    return mounts;
  }

  const run = planDockerProgram(params, {
    // A new one each time, so a project may run twice at once.
    containerName: `rattlebell-run-${randomUUID()}`,
    mounts: mounts.value,
  });
  const relay = startPortRelay({
    findLauncherHostPort: () => findPublishedPort(run, params.env),
    reportPort: params.reportPort,
  });
  const outcome = await params.startProgram({
    command: planDockerRun(run),
    folderPath: params.folderPath,
    env: params.env,
  });

  await relay.stop();

  if (outcome.kind === 'not-started')
  {
    return {
      success: false,
      error: buildDockerUnavailableError({
        outcome: outcome,
        dockerCommandText: 'docker run',
        commandText: params.commandText,
        platform: params.platform,
      }),
    };
  }

  if (!hasSucceeded(outcome))
  {
    // The docker client may have ended before its container, by a signal or a third Ctrl+C.
    await removeDockerContainer({ run: run, env: params.env, onLine: () => undefined });
  }

  // A program may end with a status of Docker itself, and then its launcher waits until it answered once.
  const refusedError = outcome.kind === 'exited' && !relay.hasAnswered()
    ? findUnansweredRunError({
      exitCode: outcome.exitCode,
      commandText: params.commandText,
      platform: params.platform,
    })
    : null;

  return refusedError === null ? { success: true, value: outcome } : { success: false, error: refusedError };
};
