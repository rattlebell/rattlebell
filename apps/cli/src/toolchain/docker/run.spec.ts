import { describe, expect, it } from 'vitest';

import type { DockerMount, DockerRun } from './run.ts';

import { planDockerRun } from './run.ts';

const minimalRun: DockerRun = {
  image: 'example.com/image@sha256:abc',
  containerName: null,
  user: { userId: 1000, groupId: 1001 },
  network: 'none',
  env: {},
  folderPath: '/work/app',
  mounts: [],
  command: ['/bin/tool'],
};

const planMountOption = (mount: DockerMount): string | undefined =>
{
  const command = planDockerRun({ ...minimalRun, mounts: [mount] });

  return command[command.indexOf('--mount') + 1];
};

describe('planDockerRun', () =>
{
  it('plans the whole command line of a named run with variables, a network, and mounts', () =>
  {
    const command = planDockerRun({
      image: 'example.com/image@sha256:abc',
      containerName: 'rattlebell-check-1000',
      user: { userId: 1000, groupId: 1001 },
      network: 'bridge',
      env: { HOME: '/var/tmp/home', USER: 'bell' },
      folderPath: '/work/app',
      mounts: [
        { kind: 'bind', source: '/home/user/app', containerPath: '/work/app', isReadOnly: false },
        { kind: 'volume', source: 'rattlebell-check-1000', containerPath: '/var/tmp', isReadOnly: true },
      ],
      command: ['bazel', 'build', '//:app'],
    });

    expect(command).toEqual([
      'docker',
      'run',
      '--rm',
      '--name',
      'rattlebell-check-1000',
      '--init',
      '--env',
      'TINI_KILL_PROCESS_GROUP=1',
      '--quiet',
      '--platform',
      'linux/amd64',
      '--network',
      'bridge',
      '--read-only',
      '--tmpfs',
      '/tmp',
      '--cap-drop',
      'ALL',
      '--security-opt',
      'no-new-privileges',
      '--user',
      '1000:1001',
      '--workdir',
      '/work/app',
      '--env',
      'HOME=/var/tmp/home',
      '--env',
      'USER=bell',
      '--mount',
      'type=bind,source=/home/user/app,target=/work/app',
      '--mount',
      'type=volume,source=rattlebell-check-1000,target=/var/tmp,readonly',
      '--entrypoint',
      'bazel',
      'example.com/image@sha256:abc',
      'build',
      '//:app',
    ]);
  });

  it('plans a run without a name, a variable, or a mount', () =>
  {
    expect(planDockerRun(minimalRun)).toEqual([
      'docker',
      'run',
      '--rm',
      '--init',
      '--env',
      'TINI_KILL_PROCESS_GROUP=1',
      '--quiet',
      '--platform',
      'linux/amd64',
      '--network',
      'none',
      '--read-only',
      '--tmpfs',
      '/tmp',
      '--cap-drop',
      'ALL',
      '--security-opt',
      'no-new-privileges',
      '--user',
      '1000:1001',
      '--workdir',
      '/work/app',
      '--entrypoint',
      '/bin/tool',
      'example.com/image@sha256:abc',
    ]);
  });

  it.each([
    { title: 'a comma', source: '/home/my,app', field: '"source=/home/my,app"' },
    { title: 'a double quote', source: '/home/my"app', field: '"source=/home/my""app"' },
    { title: 'a line feed', source: '/home/my\napp', field: '"source=/home/my\napp"' },
    { title: 'a carriage return', source: '/home/my\rapp', field: '"source=/home/my\rapp"' },
  ])('quotes the field of a mount whose path holds $title, and no other field', (testCase) =>
  {
    expect(planMountOption({ kind: 'bind', source: testCase.source, containerPath: '/work', isReadOnly: true }))
      .toBe(`type=bind,${testCase.field},target=/work,readonly`);
  });

  it('quotes the path in the container too', () =>
  {
    expect(planMountOption({ kind: 'bind', source: '/home/app', containerPath: '/work/my,app', isReadOnly: false }))
      .toBe('type=bind,source=/home/app,"target=/work/my,app"');
  });

  it('throws on an empty command', () =>
  {
    expect(() => planDockerRun({ ...minimalRun, command: [] })).toThrow('A docker run holds no command.');
  });
});
