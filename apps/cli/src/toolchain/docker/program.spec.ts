import { readFile } from 'node:fs/promises';
import { createServer } from 'node:net';

import { describe, expect, it } from 'vitest';

import type { UnboundedProcessEnd } from '@rattlebell/child-process/foreground-process';
import type { BellResult } from '@rattlebell/contract/errors';

import type { RelayedPort } from './port-relay.ts';

import { runForegroundProcess } from '@rattlebell/child-process/foreground-process';

import { getSpecError } from '../../testing/bell-result.ts';
import { createSpecDocker } from '../../testing/docker.ts';
import { listenOnSpecPort } from '../../testing/tcp.ts';
import { createTemporaryFolder } from '../../testing/temporary-folder.ts';
import { listProgramVariableNames, planDockerProgram, runDockerProgram } from './program.ts';
import { planDockerRun } from './run.ts';

const SECRET = 'spec-secret-value';

const specProgram = {
  image: 'example.com/image@sha256:abc',
  imagePull: 'missing' as const,
  pythonPath: '/usr/bin/python3',
  user: { userId: 501, groupId: 20 },
  folderPath: '/work/app',
  programPath: '/work/app/.rattlebell/build/app',
  programArguments: ['a b', '--help'],
  env: { DATABASE_PASSWORD: SECRET, PATH: '/opt/bin', HOME: '/Users/ada' },
  stdin: 'terminal' as const,
};

describe('planDockerProgram', () =>
{
  it('plans the whole command line, with the name of each variable and no value of one', () =>
  {
    const command = planDockerRun(planDockerProgram(specProgram, {
      containerName: 'rattlebell-run-1',
      mounts: [{ source: '/work/app', containerPath: '/work/app', isReadOnly: false }],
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
    const command = planDockerRun(
      planDockerProgram({ ...specProgram, stdin: testCase.stdin }, { containerName: 'rattlebell-run-1', mounts: [] }),
    );

    expect(command.filter((argument) => argument === '--interactive' || argument === '--tty')).toEqual(
      testCase.options,
    );
  });
});

describe('listProgramVariableNames', () =>
{
  it('leaves out the variables that describe this machine, and keeps every other', () =>
  {
    const machineNames = [
      ...['PATH', 'HOME', 'TMPDIR', 'SHELL', 'PWD', 'OLDPWD', 'SHLVL', 'USER', 'LOGNAME', '_'],
      ...['SSH_AUTH_SOCK', 'DOCKER_HOST', 'XPC_FLAGS', '__CFBundleIdentifier'],
    ];
    const programNames = ['PORT', 'DATABASE_URL', 'HOMEPAGE', 'USER_ID', 'LANG'];
    const env = Object.fromEntries([...machineNames, ...programNames].map((name) => [name, 'value']));

    expect(listProgramVariableNames(env)).toEqual(programNames);
  });
});

type SpecDockerRun = {
  end: BellResult<UnboundedProcessEnd>;
  reportedPorts: RelayedPort[];
};

const runSpecProgram = async (path: string): Promise<SpecDockerRun> =>
{
  const reportedPorts: RelayedPort[] = [];

  const end = await runDockerProgram({
    ...specProgram,
    folderPath: await createTemporaryFolder(),
    env: { DATABASE_PASSWORD: SECRET, PATH: path },
    stdin: 'closed',
    commandText: 'bell run',
    platform: 'darwin',
    startProgram: (program) => runForegroundProcess({ ...program, sharedSignals: ['SIGINT'] }),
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

  it('answers docker-run-failed where the client ends with 125 and no launcher answered', async () =>
  {
    const { run } = await runSpecProgramToExit(125);

    expect(getSpecError(run.end)).toEqual({
      code: 'docker-run-failed',
      message: 'Docker could not run the program in the container: docker run exited with the code 125.',
      fix: 'Read the Docker output bell run reported before this error, fix its cause, then run `bell run` again.',
    });
  });

  it('takes 125 for the status of the program once its launcher answered, and reports its port', async () =>
  {
    const launcherPort = await listenOnSpecPort(createServer((socket) => socket.end('61234\n')));
    const docker = await createSpecDocker(`case "$1" in
  port) echo '127.0.0.1:${launcherPort}'; exit 0 ;;
esac
sleep 1
exit 125`);

    const { end, reportedPorts } = await runSpecProgram(`${docker.folderPath}:/usr/bin:/bin`);

    expect(end).toEqual({ success: true, value: { kind: 'exited', exitCode: 125 } });
    expect(reportedPorts).toMatchObject([{ containerPort: 61_234 }]);
  });

  it('answers docker-not-found where no docker is on the PATH', async () =>
  {
    const { end } = await runSpecProgram(await createTemporaryFolder());

    expect(getSpecError(end).code).toBe('docker-not-found');
  });
});
