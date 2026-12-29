import { describe, expect, it } from 'vitest';

import type { DockerMount, DockerRun } from './run.ts';

import { isolatedDockerReach, planDockerRun } from './run.ts';

const minimalRun: DockerRun = {
  image: 'example.com/image@sha256:abc',
  imagePull: 'missing',
  containerName: 'rattlebell-1000',
  user: { userId: 1000, groupId: 1001 },
  env: {},
  folderPath: '/work/app',
  mounts: [],
  reach: isolatedDockerReach,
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
      imagePull: 'missing',
      containerName: 'rattlebell-1000',
      user: { userId: 1000, groupId: 1001 },
      env: { HOME: '/work/app/home', USER: 'bell' },
      folderPath: '/work/app',
      mounts: [
        { kind: 'bind', sourcePath: '/home/user/app', containerPath: '/work/app', isReadOnly: false },
        { kind: 'volume', volumeName: 'spec-toolchain', containerPath: '/toolchain', isReadOnly: true },
      ],
      reach: isolatedDockerReach,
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
      'type=volume,source=spec-toolchain,target=/toolchain,readonly',
      '--entrypoint',
      '/usr/bin/python3',
      'example.com/image@sha256:abc',
      '/toolchain/cargo_rattle.py',
      'prove',
    ]);
  });

  it('adds nothing but the option that keeps Docker from downloading the image where the run may not', () =>
  {
    const command = planDockerRun(minimalRun);
    const quietIndex = command.indexOf('--quiet');

    expect(planDockerRun({ ...minimalRun, imagePull: 'never' })).toEqual(
      command.toSpliced(quietIndex + 1, 0, '--pull', 'never'),
    );
  });

  it.each([
    { title: 'a comma', sourcePath: '/home/my,app', field: '"source=/home/my,app"' },
    { title: 'a double quote', sourcePath: '/home/my"app', field: '"source=/home/my""app"' },
    { title: 'a line feed', sourcePath: '/home/my\napp', field: '"source=/home/my\napp"' },
    { title: 'a carriage return', sourcePath: '/home/my\rapp', field: '"source=/home/my\rapp"' },
    { title: 'a comma on a drive', sourcePath: String.raw`D:\my,app`, field: String.raw`"source=D:\my,app"` },
  ])('quotes the field of a mount whose path holds $title, and no other field', (testCase) =>
  {
    expect(
      planMountOption({ kind: 'bind', sourcePath: testCase.sourcePath, containerPath: '/work', isReadOnly: true }),
    ).toBe(`type=bind,${testCase.field},target=/work,readonly`);
  });

  it.each([
    { title: 'a drive', sourcePath: String.raw`D:\work\app` },
    { title: 'a space', sourcePath: String.raw`C:\Users\Ada Lovelace\my app` },
    { title: 'more than 260 characters', sourcePath: String.raw`C:\${'folder\\'.repeat(40)}app` },
    { title: 'a folder of WSL2', sourcePath: String.raw`\\wsl.localhost\Ubuntu\home\me` },
    { title: 'a network share', sourcePath: String.raw`\\server\share\my app` },
  ])('hands Docker a path of Windows with $title as Windows writes it', ({ sourcePath }) =>
  {
    expect(planMountOption({ kind: 'bind', sourcePath: sourcePath, containerPath: '/work', isReadOnly: false }))
      .toBe(`type=bind,source=${sourcePath},target=/work`);
  });

  it('quotes the path in the container too', () =>
  {
    expect(
      planMountOption({ kind: 'bind', sourcePath: '/home/app', containerPath: '/work/my,app', isReadOnly: false }),
    ).toBe('type=bind,source=/home/app,"target=/work/my,app"');
  });

  it('throws on an empty command', () =>
  {
    expect(() => planDockerRun({ ...minimalRun, command: [] })).toThrow('A docker run holds no command.');
  });
});
