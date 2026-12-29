import type { UnboundedProcessEnd } from '@rattlebell/child-process/foreground-process';
import type { BellResult } from '@rattlebell/contract/errors';

import type { CompilerCommandText, ContainerHostSystem, HostUser, ImagePull } from '../host.ts';
import type { StartProgram } from '../program-start.ts';
import type { DockerClientPlace } from './client.ts';
import type { RelayedPort } from './port-relay.ts';
import type { DockerReach, DockerRun } from './run.ts';

import { randomUUID } from 'node:crypto';
import { win32 } from 'node:path';

import { hasSucceeded } from '@rattlebell/child-process/child-process';

import { loadMounts, removeDockerContainer, runDockerCommand } from './client.ts';
import { buildDockerUnavailableError, findUnansweredRunError } from './faults.ts';
import { startPortRelay } from './port-relay.ts';
import { LAUNCHER_PORT, launcherScript } from './program-launcher.ts';
import { planDockerRun } from './run.ts';

// The home folder of the program, and the one folder beside its own it can write to.
const HOME_FOLDER_PATH = '/tmp';

// The name by which a program in the container reaches this machine; Docker Desktop knows it by itself.
const HOST_ENTRY = 'host.docker.internal:host-gateway';

const PORT_LOOKUP_TIMEOUT = { afterMs: 5000, graceMs: 1000 };

const posixVariableNames = [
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

const posixVariablePrefixes = ['SSH_', 'DOCKER_', 'XPC_', '__CF'];

// The variables that describe the machine, by their name or by how it begins.
type MachineVariables = {
  names: string[];
  prefixes: string[];
  toComparedName: (name: string) => string;
};

const machineVariables: Record<ContainerHostSystem, MachineVariables> = {
  posix: {
    names: posixVariableNames,
    prefixes: posixVariablePrefixes,
    toComparedName: (name) => name,
  },
  // Beside those of the other systems, which a shell such as the one of Git for Windows sets there too.
  windows: {
    names: [
      ...posixVariableNames,
      'PATHEXT',
      'TEMP',
      'TMP',
      'USERPROFILE',
      'USERNAME',
      'HOMEDRIVE',
      'HOMEPATH',
      'COMPUTERNAME',
      'LOGONSERVER',
      'USERDNSDOMAIN',
      'SESSIONNAME',
      'CLIENTNAME',
      'SYSTEMROOT',
      'SYSTEMDRIVE',
      'WINDIR',
      'COMSPEC',
      'APPDATA',
      'LOCALAPPDATA',
      'ALLUSERSPROFILE',
      'PROGRAMDATA',
      'PROGRAMW6432',
      'COMMONPROGRAMW6432',
      'PUBLIC',
      'PSMODULEPATH',
      'OS',
      'NUMBER_OF_PROCESSORS',
      'DRIVERDATA',
    ],
    prefixes: [
      ...posixVariablePrefixes,
      'USERDOMAIN',
      'PROGRAMFILES',
      'COMMONPROGRAMFILES',
      'PROCESSOR_',
      'ONEDRIVE',
      // Such as =C:, the folder cmd stands in on a drive.
      '=',
    ],
    // Windows tells no two names apart by their case.
    toComparedName: (name) => name.toUpperCase(),
  },
};

const listProgramVariableNames = (hostSystem: ContainerHostSystem, env: Record<string, string>): string[] =>
{
  const { names, prefixes, toComparedName } = machineVariables[hostSystem];

  return Object.keys(env).filter((name) =>
  {
    const comparedName = toComparedName(name);

    return !names.includes(comparedName) && !prefixes.some((prefix) => comparedName.startsWith(prefix));
  });
};

type ProgramOnHost = {
  hostSystem: ContainerHostSystem;
  // The program runs in it.
  folderPath: string;
  // Anywhere on this machine.
  programPath: string;
  // Of the docker client.
  env: Record<string, string>;
};

// What of the host a program meets in its container.
type ProgramView = {
  folderPath: string;
  programPath: string;
  // Of the variables that mean the same in the container, and none that describes the host.
  variableNames: string[];
};

// A program may name a path of its folder, so it finds both at their own paths wherever a container can hold them.
export const buildProgramView = (program: ProgramOnHost): ProgramView =>
{
  const variableNames = listProgramVariableNames(program.hostSystem, program.env);

  switch (program.hostSystem)
  {
    case 'posix':
      return {
        folderPath: program.folderPath,
        programPath: program.programPath,
        variableNames: variableNames,
      };
    case 'windows':
      return {
        folderPath: '/rattlebell/project',
        programPath: `/rattlebell/program/${win32.basename(program.programPath)}`,
        variableNames: variableNames,
      };
  }
};

type DockerProgram = {
  image: string;
  imagePull: ImagePull;
  // In the image.
  pythonPath: string;
  user: HostUser;
  programArguments: string[];
  stdin: DockerReach['stdin'];
};

export const planDockerProgram = (
  program: DockerProgram,
  container: Pick<DockerRun, 'containerName' | 'mounts'> & { view: ProgramView; },
): DockerRun =>
{
  return {
    image: program.image,
    imagePull: program.imagePull,
    containerName: container.containerName,
    user: program.user,
    env: { HOME: HOME_FOLDER_PATH },
    folderPath: container.view.folderPath,
    mounts: container.mounts,
    reach: {
      network: 'bridge',
      publishedPorts: [LAUNCHER_PORT],
      addedHosts: [HOST_ENTRY],
      // A folder in memory would hide the folder of the run at the same path.
      memoryFolderPaths: container.view.folderPath === HOME_FOLDER_PATH ? [] : [HOME_FOLDER_PATH],
      passedVariableNames: container.view.variableNames,
      stdin: program.stdin,
    },
    // -I, so no variable of the shell and no file of the project changes the launcher.
    command: [
      program.pythonPath,
      '-I',
      '-c',
      launcherScript,
      String(LAUNCHER_PORT),
      container.view.programPath,
      ...program.programArguments,
    ],
  };
};

const PUBLISHED_ADDRESS_EXPRESSION = /^127\.0\.0\.1:(\d+)$/u;

const findPublishedPort = async (containerName: string, client: DockerClientPlace): Promise<number | null> =>
{
  const lookup = await runDockerCommand(
    { folderPath: client.folderPath, env: client.env, timeout: PORT_LOOKUP_TIMEOUT },
    { name: 'port', arguments: [containerName, `${LAUNCHER_PORT}/tcp`] },
  );

  if (!hasSucceeded(lookup.outcome))
  {
    return null;
  }

  const port = lookup.outputLines
    .map((line) => PUBLISHED_ADDRESS_EXPRESSION.exec(line)?.[1])
    .find((text) => text !== undefined);

  return port === undefined ? null : Number(port);
};

// Runs a program for x86-64 Linux in a container on the network, and each port it listens on, also on 127.0.0.1 alone,
// on 127.0.0.1 of this machine.
export const runDockerProgram = async (
  params: DockerProgram & ProgramOnHost & {
    commandText: CompilerCommandText;
    // Of this machine.
    platform: string;
    startProgram: StartProgram;
    reportPort: (port: RelayedPort) => void;
  },
): Promise<BellResult<UnboundedProcessEnd>> =>
{
  const view = buildProgramView(params);
  const mounts = await loadMounts([
    { kind: 'path', path: params.folderPath, containerPath: view.folderPath, isReadOnly: false },
    { kind: 'path', path: params.programPath, containerPath: view.programPath, isReadOnly: true },
  ]);

  if (!mounts.success)
  {
    return mounts;
  }

  // A new one each time, so a project may run twice at once.
  const containerName = `rattlebell-run-${randomUUID()}`;
  const run = planDockerProgram(params, { containerName: containerName, mounts: mounts.value, view: view });
  const relay = startPortRelay({
    findLauncherHostPort: () => findPublishedPort(containerName, params),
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
        dockerCommandName: 'run',
        commandText: params.commandText,
        platform: params.platform,
      }),
    };
  }

  if (!hasSucceeded(outcome))
  {
    // The docker client may have ended before its container, by a signal or a third Ctrl+C.
    await removeDockerContainer({
      folderPath: params.folderPath,
      env: params.env,
      containerName: containerName,
      onLine: () => undefined,
    });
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
