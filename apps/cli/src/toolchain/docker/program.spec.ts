import { readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { UnboundedProcessEnd } from '@rattlebell/child-process/foreground-process';
import type { BellResult } from '@rattlebell/contract/errors';

import type { ContainerHostSystem } from '../host.ts';
import type { RelayedPort } from './port-relay.ts';

import { runForegroundProcess } from '@rattlebell/child-process/foreground-process';
import { createSpecProgram } from '@rattlebell/child-process/program.fixtures';

import { getSpecError } from '../../testing/bell-result.ts';
import { createSpecDocker } from '../../testing/docker.ts';
import { listenOnSpecPort } from '../../testing/tcp.ts';
import { createTemporaryFolder } from '../../testing/temporary-folder.ts';
import { buildProgramView, planDockerProgram, runDockerProgram } from './program.ts';
import { planDockerRun } from './run.ts';

const SECRET = 'spec-secret-value';

const specProgram = {
  image: 'example.com/image@sha256:abc',
  imagePull: 'missing' as const,
  pythonPath: '/usr/bin/python3',
  user: { userId: 501, groupId: 20 },
  hostSystem: 'posix' as const,
  folderPath: '/work/app',
  programPath: '/work/app/.rattlebell/build/app',
  programArguments: ['a b', '--help'],
  env: { DATABASE_PASSWORD: SECRET, PATH: '/opt/bin', HOME: '/Users/ada' },
  stdin: 'terminal' as const,
};

const specContainer = { containerName: 'rattlebell-run-1', mounts: [], view: buildProgramView(specProgram) };

describe('planDockerProgram', () =>
{
  it('plans the whole command line, with the name of each variable and no value of one', () =>
  {
    const { programPath } = specProgram;
    const command = planDockerRun(planDockerProgram(specProgram, {
      ...specContainer,
      mounts: [
        { kind: 'bind', sourcePath: '/work/app', containerPath: '/work/app', isReadOnly: false },
        { kind: 'bind', sourcePath: programPath, containerPath: programPath, isReadOnly: true },
      ],
    }));

    expect(command).toEqual([
      'docker',
      'run',
      '--rm',
      '--name',
      'rattlebell-run-1',
      '--init',
      '--env',
      'TINI_KILL_PROCESS_GROUP=1',
      '--quiet',
      '--platform',
      'linux/amd64',
      '--network',
      'bridge',
      '--publish',
      '127.0.0.1::49152',
      '--add-host',
      'host.docker.internal:host-gateway',
      '--tmpfs',
      '/tmp',
      '--env',
      'DATABASE_PASSWORD',
      '--interactive',
      '--tty',
      '--read-only',
      '--cap-drop',
      'ALL',
      '--security-opt',
      'no-new-privileges',
      '--user',
      '501:20',
      '--workdir',
      '/work/app',
      '--env',
      'HOME=/tmp',
      '--mount',
      'type=bind,source=/work/app,target=/work/app',
      '--mount',
      'type=bind,source=/work/app/.rattlebell/build/app,target=/work/app/.rattlebell/build/app,readonly',
      '--entrypoint',
      '/usr/bin/python3',
      'example.com/image@sha256:abc',
      '-I',
      '-c',
      expect.stringContaining('def list_ports'),
      '49152',
      '/work/app/.rattlebell/build/app',
      'a b',
      '--help',
    ]);
    expect(command.join('\n')).not.toContain(SECRET);
  });

  it.each([
    { stdin: 'open' as const, options: ['--interactive'] },
    { stdin: 'closed' as const, options: [] },
  ])('takes the options $options for a stdin that is $stdin', (testCase) =>
  {
    const command = planDockerRun(planDockerProgram({ ...specProgram, stdin: testCase.stdin }, specContainer));

    expect(command.filter((argument) => argument === '--interactive' || argument === '--tty')).toEqual(
      testCase.options,
    );
  });

  it.each([
    { folderPath: '/tmp', memoryFolderPaths: [] },
    { folderPath: '/tmp/app', memoryFolderPaths: ['/tmp'] },
    // Of a shell in /tmp on a Mac, where that is a link.
    { folderPath: '/private/tmp', memoryFolderPaths: ['/tmp'] },
  ])('keeps $memoryFolderPaths in memory for a run in $folderPath, and HOME at /tmp', (testCase) =>
  {
    const run = planDockerProgram(specProgram, {
      ...specContainer,
      view: buildProgramView({ ...specProgram, folderPath: testCase.folderPath }),
    });

    expect(run.reach.memoryFolderPaths).toEqual(testCase.memoryFolderPaths);
    expect(run.env).toEqual({ HOME: '/tmp' });
  });
});

describe('buildProgramView', () =>
{
  it('keeps the paths of a Mac and of Linux', () =>
  {
    expect(buildProgramView(specProgram)).toMatchObject({
      folderPath: specProgram.folderPath,
      programPath: specProgram.programPath,
    });
  });

  it.each([
    String.raw`D:\my work\app\.rattlebell\build\app`,
    String.raw`\\wsl.localhost\Ubuntu\home\me\app`,
  ])('gives the project and the program of Windows at %s places a container can hold', (programPath) =>
  {
    expect(
      buildProgramView({ hostSystem: 'windows', folderPath: 'D:\\my work\\app', programPath: programPath, env: {} }),
    ).toEqual({ folderPath: '/rattlebell/project', programPath: '/rattlebell/program/app', variableNames: [] });
  });

  it('leaves out the variables that describe a machine of Windows, whatever their case', () =>
  {
    const machineNames = [
      ...['Path', 'PATHEXT', 'TEMP', 'tmp', 'USERPROFILE', 'USERNAME', 'USERDOMAIN', 'USERDOMAIN_ROAMINGPROFILE'],
      ...['HOMEDRIVE', 'HOMEPATH', 'Home', 'COMPUTERNAME', 'LOGONSERVER', 'SESSIONNAME', 'SystemRoot', 'SystemDrive'],
      ...['windir', 'ComSpec', 'APPDATA', 'LOCALAPPDATA', 'ALLUSERSPROFILE', 'ProgramData', 'ProgramFiles'],
      ...['ProgramFiles(x86)', 'ProgramW6432', 'CommonProgramFiles', 'CommonProgramFiles(x86)', 'CommonProgramW6432'],
      ...['PUBLIC', 'PSModulePath', 'OS', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OneDrive'],
      ...['OneDriveConsumer', 'DriverData', '=C:', 'docker_host', 'SHELL', 'USERDNSDOMAIN', 'CLIENTNAME'],
    ];
    const programNames = ['PORT', 'Database_Url', 'HOMEPAGE', 'USER_ID', 'OS_REGION', 'TEMPERATURE'];
    const env = Object.fromEntries([...machineNames, ...programNames].map((name) => [name, 'value']));

    expect(buildProgramView({ ...specProgram, hostSystem: 'windows', env: env }).variableNames).toEqual(programNames);
  });

  it('leaves out the variables that describe a machine of another system, and keeps every other', () =>
  {
    const machineNames = [
      ...['PATH', 'HOME', 'TMPDIR', 'SHELL', 'PWD', 'OLDPWD', 'SHLVL', 'USER', 'LOGNAME', '_'],
      ...['SSH_AUTH_SOCK', 'DOCKER_HOST', 'XPC_FLAGS', '__CFBundleIdentifier'],
    ];
    // The last two are names of a machine on Windows alone.
    const programNames = ['PORT', 'DATABASE_URL', 'HOMEPAGE', 'USER_ID', 'LANG', 'path', 'TEMP'];
    const env = Object.fromEntries([...machineNames, ...programNames].map((name) => [name, 'value']));

    expect(buildProgramView({ ...specProgram, env: env }).variableNames).toEqual(programNames);
  });
});

type SpecDockerRun = {
  end: BellResult<UnboundedProcessEnd>;
  reportedPorts: RelayedPort[];
};

const runSpecProgram = async (path: string, hostSystem: ContainerHostSystem = 'posix'): Promise<SpecDockerRun> =>
{
  const reportedPorts: RelayedPort[] = [];
  // Outside the folder of the run, as one of the program store.
  const programFolderPath = await createSpecProgram('app', 'exit 0');

  const end = await runDockerProgram({
    ...specProgram,
    hostSystem: hostSystem,
    programPath: join(programFolderPath, 'app'),
    folderPath: await createTemporaryFolder(),
    env: { DATABASE_PASSWORD: SECRET, PATH: path },
    stdin: 'closed',
    commandText: 'bell run',
    platform: 'darwin',
    startProgram: (program) => runForegroundProcess({ ...program, isInterruptShared: true }),
    reportPort: (port) =>
    {
      reportedPorts.push(port);
    },
  });

  return { end: end, reportedPorts: reportedPorts };
};

// A docker whose run ends with the exit code and whose container publishes no port.
const runSpecProgramToExit = async (exitCode: number): Promise<{ run: SpecDockerRun; calls: string; }> =>
{
  const docker = await createSpecDocker(`[ "$1" = run ] && exit ${exitCode}; exit 1`);
  const run = await runSpecProgram(`${docker.folderPath}:/usr/bin:/bin`);

  return { run: run, calls: await readFile(docker.callsPath, 'utf8') };
};

describe('runDockerProgram', () =>
{
  it('answers the exit code of the program and removes nothing after a success', async () =>
  {
    const { run, calls } = await runSpecProgramToExit(0);

    expect(run.end).toEqual({ success: true, value: { kind: 'exited', exitCode: 0 } });
    expect(calls).not.toMatch(/^rm /mu);
  });

  it('answers another exit code too, and removes a container the client may have left', async () =>
  {
    const { run, calls } = await runSpecProgramToExit(3);

    expect(run.end).toEqual({ success: true, value: { kind: 'exited', exitCode: 3 } });
    expect(calls).toMatch(/^rm --force rattlebell-run-[0-9a-f-]{36}$/mu);
  });

  it('mounts the folder writable and the program outside it read-only, each at its own path', async () =>
  {
    const { calls } = await runSpecProgramToExit(0);

    expect(calls).toMatch(
      /--mount type=bind,source=(\S+),target=\S+ --mount type=bind,source=(?!\1)(\S+)\/app,target=\S+\/app,readonly /u,
    );
  });

  it('mounts, runs in, and starts what it names in the container on Windows', async () =>
  {
    const docker = await createSpecDocker('[ "$1" = run ] && exit 0; exit 1');

    await runSpecProgram(`${docker.folderPath}:/usr/bin:/bin`, 'windows');

    const calls = await readFile(docker.callsPath, 'utf8');

    expect(calls).toContain(' --workdir /rattlebell/project ');
    expect(calls).toMatch(/ --mount type=bind,source=\S+,target=\/rattlebell\/project /u);
    expect(calls).toMatch(/ --mount type=bind,source=\S+\/app,target=\/rattlebell\/program\/app,readonly /u);
    expect(calls).toContain(' /rattlebell/program/app a b --help\n');
  });

  it.each([
    { exitCode: 125, code: 'docker-run-failed' },
    { exitCode: 126, code: 'docker-run-failed' },
    { exitCode: 127, code: 'host-unsupported' },
  ])('answers $code where the client ends with $exitCode and no launcher answered', async (testCase) =>
  {
    const { run } = await runSpecProgramToExit(testCase.exitCode);

    expect(getSpecError(run.end).code).toBe(testCase.code);
  });

  it.each([125, 126, 127])('takes %i for the status of the program once its launcher answered', async (exitCode) =>
  {
    const launcherPort = await listenOnSpecPort(createServer((socket) => socket.end('61234\n')));
    const docker = await createSpecDocker(`case "$1" in
  port) echo '127.0.0.1:${launcherPort}'; exit 0 ;;
esac
sleep 1
exit ${exitCode}`);

    const { end, reportedPorts } = await runSpecProgram(`${docker.folderPath}:/usr/bin:/bin`);

    expect(end).toEqual({ success: true, value: { kind: 'exited', exitCode: exitCode } });
    expect(reportedPorts).toMatchObject([{ containerPort: 61_234 }]);
  });

  it('answers docker-not-found where no docker is on the PATH', async () =>
  {
    const { end } = await runSpecProgram(await createTemporaryFolder());

    expect(getSpecError(end).code).toBe('docker-not-found');
  });
});
