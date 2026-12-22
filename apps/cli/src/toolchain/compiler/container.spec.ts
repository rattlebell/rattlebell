import { describe, expect, it } from 'vitest';

import type { DockerMount } from '../docker/run.ts';

import { buildCompilerDockerRun, COMPILER_CONTAINER_IMAGE } from './container.ts';

describe('buildCompilerDockerRun', () =>
{
  it('runs the command in the pinned image as the user, without a name, a network, or a variable', () =>
  {
    const mounts: DockerMount[] = [
      { kind: 'bind', source: '/home/user/project/crate', containerPath: '/work/crate', isReadOnly: true },
      { kind: 'bind', source: '/home/user/project/target', containerPath: '/out', isReadOnly: false },
    ];

    expect(buildCompilerDockerRun({
      command: ['/rattle/bin/rattle', 'build', 'src/lib.rs'],
      folderPath: '/work/crate',
      mounts: mounts,
      user: { userId: 1000, groupId: 1001 },
    })).toEqual({
      image: COMPILER_CONTAINER_IMAGE,
      containerName: null,
      user: { userId: 1000, groupId: 1001 },
      network: 'none',
      env: {},
      folderPath: '/work/crate',
      mounts: mounts,
      command: ['/rattle/bin/rattle', 'build', 'src/lib.rs'],
    });
  });
});
