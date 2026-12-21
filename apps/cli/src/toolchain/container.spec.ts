import { describe, expect, it } from 'vitest';

import type { ChildProcessOutcome } from '@rattlebell/child-process/child-process';
import type { PackageName } from '@rattlebell/contract/names';

import {
  COMPILER_CONTAINER_IMAGE,
  containerOutcomeToError,
  dockerProbeOutcomeToError,
  planContainerRun,
} from './container.ts';

const CRATE_NAME = 'rattle-core' as PackageName;
const USER = { userId: 1000, groupId: 1001 };

const EXITED_0: ChildProcessOutcome = { kind: 'exited', exitCode: 0 };
const EXITED_255: ChildProcessOutcome = { kind: 'exited', exitCode: 255 };

describe('planContainerRun', () =>
{
  it('plans the docker run with the mounts, the user, and the image before the command', () =>
  {
    const plan = planContainerRun({
      command: ['/rattle/bin/rattle', 'build', 'src/lib.rs'],
      folderPath: '/work/crate',
      readMounts: [
        { hostPath: '/home/user/project/crate', containerPath: '/work/crate' },
        { hostPath: '/home/user/project/deps/core', containerPath: '/work/deps/core' },
      ],
      outputMount: { hostPath: '/home/user/project/target', containerPath: '/out' },
      user: USER,
    });

    expect(plan).toEqual({
      success: true,
      value: [
        'docker',
        'run',
        '--rm',
        '--init',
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
        '/work/crate',
        '--mount',
        'type=bind,source=/home/user/project/crate,target=/work/crate,readonly',
        '--mount',
        'type=bind,source=/home/user/project/deps/core,target=/work/deps/core,readonly',
        '--mount',
        'type=bind,source=/home/user/project/target,target=/out',
        COMPILER_CONTAINER_IMAGE,
        '/rattle/bin/rattle',
        'build',
        'src/lib.rs',
      ],
    });
  });

  it('pins the image by the digest of the linux/amd64 manifest', () =>
  {
    expect(COMPILER_CONTAINER_IMAGE).toBe(
      'gcr.io/distroless/static-debian13@sha256:7f8dc7b7524fd10b4b855490a1837aacb4fb0be153f80e181c56902210f6a94f',
    );
  });

  it.each([
    { label: 'a read mount', path: '/home/user/my,crate' },
    { label: 'the output host path', path: '/home/user/my,target' },
  ])('refuses a comma in $label and names the path with the fix', ({ path }) =>
  {
    const plan = planContainerRun({
      command: ['/rattle/bin/rattle'],
      folderPath: '/work/crate',
      readMounts: [{ hostPath: path, containerPath: '/work/crate' }],
      outputMount: { hostPath: '/home/user/project/target', containerPath: '/out' },
      user: USER,
    });

    const error = plan.success ? null : plan.error;

    expect(error?.code).toBe('build-failed');
    expect(error?.message).toContain(path);
    expect(error?.fix).toContain('holds no comma');
  });
});

describe('dockerProbeOutcomeToError', () =>
{
  it('returns null when docker version exits with 0', () =>
  {
    expect(dockerProbeOutcomeToError(EXITED_0)).toBeNull();
  });

  it('answers docker-not-found when docker is not on the PATH', () =>
  {
    const error = dockerProbeOutcomeToError({ kind: 'not-started', errorCode: 'ENOENT' });

    expect(error?.code).toBe('docker-not-found');
    expect(error?.message).toContain('finds no `docker` on the PATH');
    expect(error?.fix).toContain('Install Docker Desktop, or Docker Engine on Linux');
  });

  it.each<{ outcome: ChildProcessOutcome; text: string; }>([
    { outcome: { kind: 'exited', exitCode: 1 }, text: 'exited with the code 1' },
    { outcome: { kind: 'killed', signal: 'SIGTERM' }, text: 'was killed by the signal SIGTERM' },
    { outcome: { kind: 'not-started', errorCode: 'EACCES' }, text: 'could not start: EACCES' },
  ])('answers docker-not-running when $text', ({ outcome, text }) =>
  {
    const error = dockerProbeOutcomeToError(outcome);

    expect(error?.code).toBe('docker-not-running');
    expect(error?.message).toContain(`\`docker version\` ${text}`);
    expect(error?.fix).toContain('add the user to the group docker');
  });
});

describe('containerOutcomeToError', () =>
{
  it.each(['darwin', 'linux'])('returns null on %s when the compiler exits with 0', (platform) =>
  {
    expect(containerOutcomeToError({
      outcome: EXITED_0,
      crateName: CRATE_NAME,
      platform: platform,
      hasExecFormatError: false,
    })).toBeNull();
  });

  it('answers host-unsupported with the Rosetta fix on darwin for an exec format error', () =>
  {
    const error = containerOutcomeToError({
      outcome: EXITED_255,
      crateName: CRATE_NAME,
      platform: 'darwin',
      hasExecFormatError: true,
    });

    expect(error?.code).toBe('host-unsupported');
    expect(error?.message).toContain(`the compiler of the crate ${CRATE_NAME} could not start`);
    expect(error?.fix).toContain('Turn on Rosetta for x86-64/amd64 emulation in the settings of Docker Desktop');
  });

  it('answers host-unsupported with the binfmt fix on linux for an exec format error', () =>
  {
    const error = containerOutcomeToError({
      outcome: EXITED_255,
      crateName: CRATE_NAME,
      platform: 'linux',
      hasExecFormatError: true,
    });

    expect(error?.code).toBe('host-unsupported');
    expect(error?.fix).toContain('docker run --privileged --rm tonistiigi/binfmt --install amd64');
  });

  it('answers build-failed for exit 255 without the exec format error text', () =>
  {
    const error = containerOutcomeToError({
      outcome: EXITED_255,
      crateName: CRATE_NAME,
      platform: 'linux',
      hasExecFormatError: false,
    });

    expect(error?.code).toBe('build-failed');
    expect(error?.message).toContain(`The rattle build of the crate ${CRATE_NAME} exited with the code 255.`);
  });

  it('answers host-unsupported for SIGILL with the Rosetta fix on darwin', () =>
  {
    const error = containerOutcomeToError({
      outcome: { kind: 'exited', exitCode: 132 },
      crateName: CRATE_NAME,
      platform: 'darwin',
      hasExecFormatError: false,
    });

    expect(error?.code).toBe('host-unsupported');
    expect(error?.message).toContain('most likely AVX2');
    expect(error?.fix).toContain('Docker Desktop on macOS 15 or later');
  });

  it('answers host-unsupported for SIGILL with the QEMU 7.2 renewal on linux', () =>
  {
    const error = containerOutcomeToError({
      outcome: { kind: 'exited', exitCode: 132 },
      crateName: CRATE_NAME,
      platform: 'linux',
      hasExecFormatError: false,
    });

    expect(error?.code).toBe('host-unsupported');
    expect(error?.fix).toContain('QEMU emulates AVX2 from version 7.2 on');
  });

  it.each([125, 126, 127])('answers build-failed with docker run exited with the code %i', (exitCode) =>
  {
    const error = containerOutcomeToError({
      outcome: { kind: 'exited', exitCode: exitCode },
      crateName: CRATE_NAME,
      platform: 'darwin',
      hasExecFormatError: false,
    });

    expect(error).toMatchObject({
      code: 'build-failed',
      message:
        `Docker could not run the compiler of the crate ${CRATE_NAME} in the container: docker run exited with the code ${exitCode}.`,
    });
  });

  it('answers the compiler step error for any other outcome', () =>
  {
    const error = containerOutcomeToError({
      outcome: { kind: 'killed', signal: 'SIGKILL' },
      crateName: CRATE_NAME,
      platform: 'linux',
      hasExecFormatError: false,
    });

    expect(error?.code).toBe('build-failed');
  });
});
