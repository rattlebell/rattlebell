import { describe, expect, it } from 'vitest';

import type { DockerMount, DockerRun } from './run.ts';

import { planDockerRun } from './run.ts';

const minimalRun: DockerRun = {
  image: 'example.com/image@sha256:abc',
  containerName: 'rattlebell-1000',
  user: { userId: 1000, groupId: 1001 },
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
  it('plans the whole command line of a run with variables and mounts, without a network', () =>
  {
    const command = planDockerRun({
      image: 'example.com/image@sha256:abc',
      containerName: 'rattlebell-1000',
      user: { userId: 1000, groupId: 1001 },
      env: { HOME: '/work/app/home', USER: 'bell' },
      folderPath: '/work/app',
      mounts: [
        { source: '/home/user/app', containerPath: '/work/app', isReadOnly: false },
        { source: '/home/user/toolchain', containerPath: '/toolchain', isReadOnly: true },
      ],
      command: ['/usr/bin/python3', '/toolchain/cargo_rattle.py', 'prove'],
    });

    expect(command).toEqual([
      'docker',
      'run',
      '--rm',
      '--name',
      'rattlebell-1000',
      '--init',
      '--env',
      'TINI_KILL_PROCESS_GROUP=1',
      '--quiet',
      '--platform',
      'linux/amd64',
      '--network',
      'none',
      '--read-only',
      '--cap-drop',
      'ALL',
      '--security-opt',
      'no-new-privileges',
      '--user',
      '1000:1001',
      '--workdir',
      '/work/app',
      '--env',
      'HOME=/work/app/home',
      '--env',
      'USER=bell',
      '--mount',
      'type=bind,source=/home/user/app,target=/work/app',
      '--mount',
      'type=bind,source=/home/user/toolchain,target=/toolchain,readonly',
      '--entrypoint',
      '/usr/bin/python3',
      'example.com/image@sha256:abc',
      '/toolchain/cargo_rattle.py',
      'prove',
    ]);
  });

  it('plans a run without a variable or a mount', () =>
  {
    expect(planDockerRun(minimalRun)).toEqual([
      'docker',
      'run',
      '--rm',
      '--name',
      'rattlebell-1000',
      '--init',
      '--env',
      'TINI_KILL_PROCESS_GROUP=1',
      '--quiet',
      '--platform',
      'linux/amd64',
      '--network',
      'none',
      '--read-only',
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
    expect(planMountOption({ source: testCase.source, containerPath: '/work', isReadOnly: true }))
      .toBe(`type=bind,${testCase.field},target=/work,readonly`);
  });

  it('quotes the path in the container too', () =>
  {
    expect(planMountOption({ source: '/home/app', containerPath: '/work/my,app', isReadOnly: false }))
      .toBe('type=bind,source=/home/app,"target=/work/my,app"');
  });

  it('throws on an empty command', () =>
  {
    expect(() => planDockerRun({ ...minimalRun, command: [] })).toThrow('A docker run holds no command.');
  });
});
