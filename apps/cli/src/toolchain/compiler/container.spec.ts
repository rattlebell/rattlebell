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

  it('pins the image by the digest of the linux/amd64 manifest', () =>
  {
    expect(COMPILER_CONTAINER_IMAGE).toBe(
      'gcr.io/distroless/static-debian13@sha256:7f8dc7b7524fd10b4b855490a1837aacb4fb0be153f80e181c56902210f6a94f',
    );
  });
});
