import { describe, expect, it } from 'vitest';

import type { ChildProcessEnd } from '@rattlebell/child-process/child-process';

import type { DockerMount } from '../docker/run.ts';

import {
  BAZEL_CONTAINER_IMAGE,
  buildBazelContainerName,
  buildBazelDockerRun,
  buildBazelVolumeName,
  buildFileReadDockerRun,
  buildVersionMismatchFix,
  buildVersionTimedOutFix,
  findContainerHostFault,
  findContainerTrialHostFault,
} from './container-plan.ts';

const SPEC_USER = { userId: 501, groupId: 20 };

describe('the names of the volume and the container of Bazel', () =>
{
  it('names one volume per user', () =>
  {
    expect(buildBazelVolumeName(501)).toBe('rattlebell-check-501');
  });

  it('names one container per user and workspace, by the first 12 digits of its digest', () =>
  {
    expect(buildBazelContainerName(501, `0123456789ab${'c'.repeat(52)}`)).toBe('rattlebell-check-501-0123456789ab');
  });
});

describe('buildBazelDockerRun', () =>
{
  it('runs the command in the workspace with the network, the bind mounts, and the writable volume last', () =>
  {
    const bindMounts: DockerMount[] = [
      { kind: 'bind', source: '/real/rattle', containerPath: '/rattle', isReadOnly: true },
      { kind: 'bind', source: '/real/check', containerPath: '/project/check', isReadOnly: false },
    ];

    expect(buildBazelDockerRun({
      command: ['bazel', '--version'],
      containerName: 'rattlebell-check-501-0123456789ab',
      workspaceFolderPath: '/project/check/workspace',
      bindMounts: bindMounts,
      user: SPEC_USER,
    })).toEqual({
      image: BAZEL_CONTAINER_IMAGE,
      containerName: 'rattlebell-check-501-0123456789ab',
      user: SPEC_USER,
      network: 'bridge',
      env: { HOME: '/var/tmp/home', USER: 'bell' },
      folderPath: '/project/check/workspace',
      mounts: [
        ...bindMounts,
        { kind: 'volume', source: 'rattlebell-check-501', containerPath: '/var/tmp', isReadOnly: false },
      ],
      command: ['bazel', '--version'],
    });
  });
});

describe('buildFileReadDockerRun', () =>
{
  it('reads the volume alone, without a name, a network, or a variable, and keeps the path out of the script', () =>
  {
    const path = '/var/tmp/home/$(reboot)"; reboot';

    expect(buildFileReadDockerRun({ path: path, byteCount: 64_000, user: SPEC_USER })).toEqual({
      image: BAZEL_CONTAINER_IMAGE,
      containerName: null,
      user: SPEC_USER,
      network: 'none',
      env: {},
      folderPath: '/',
      mounts: [{ kind: 'volume', source: 'rattlebell-check-501', containerPath: '/var/tmp', isReadOnly: true }],
      command: [
        '/bin/bash',
        '-o',
        'pipefail',
        '-c',
        'head --bytes="$1" -- "$2" | base64 --wrap=0',
        'bash',
        '64000',
        path,
      ],
    });
  });
});

describe('the fixes of the version probe', () =>
{
  it('names the volume to remove for a wrong version', () =>
  {
    const fix = buildVersionMismatchFix(501, 'bell prove');

    expect(fix).toContain('`docker volume rm rattlebell-check-501`');
    expect(fix).toContain('run `bell prove` again');
  });

  it('names the image to pull for a timeout', () =>
  {
    const fix = buildVersionTimedOutFix('bell check');

    expect(fix).toContain(`\`docker pull --platform linux/amd64 ${BAZEL_CONTAINER_IMAGE}\``);
    expect(fix).toContain('--timeout');
    expect(fix).toContain('run `bell check` again');
  });
});

describe('findContainerHostFault', () =>
{
  const KILLED_MESSAGE = 'In the container, a program of the build was killed.';

  it.each<{ title: string; end: ChildProcessEnd; failedActionExitCodes: number[]; }>([
    { title: 'a success', end: { kind: 'exited', exitCode: 0 }, failedActionExitCodes: [] },
    { title: 'a failed build', end: { kind: 'exited', exitCode: 1 }, failedActionExitCodes: [1] },
    { title: 'the timeout', end: { kind: 'timed-out', exitCode: 137 }, failedActionExitCodes: [132, 137] },
    { title: 'a killed client', end: { kind: 'killed', signal: 'SIGKILL' }, failedActionExitCodes: [132, 137] },
    { title: 'an interrupted Bazel', end: { kind: 'exited', exitCode: 8 }, failedActionExitCodes: [132, 137] },
    { title: '33 of an action alone', end: { kind: 'exited', exitCode: 1 }, failedActionExitCodes: [33] },
    { title: '37 of an action alone', end: { kind: 'exited', exitCode: 1 }, failedActionExitCodes: [37] },
  ])('names no fault for $title', (testCase) =>
  {
    expect(findContainerHostFault({
      end: testCase.end,
      failedActionExitCodes: testCase.failedActionExitCodes,
      platform: 'darwin',
      commandText: 'bell check',
    })).toBeNull();
  });

  it.each<{ title: string; exitCode: number; failedActionExitCodes: number[]; }>([
    { title: '132 of the run', exitCode: 132, failedActionExitCodes: [] },
    { title: '132 of an action', exitCode: 1, failedActionExitCodes: [1, 132] },
    { title: '132 of an action over 137 of another', exitCode: 1, failedActionExitCodes: [137, 132] },
    { title: '132 of an action over 137 of the run', exitCode: 137, failedActionExitCodes: [132] },
  ])('names the CPU for $title', (testCase) =>
  {
    const fault = findContainerHostFault({
      end: { kind: 'exited', exitCode: testCase.exitCode },
      failedActionExitCodes: testCase.failedActionExitCodes,
      platform: 'darwin',
      commandText: 'bell check',
    });

    expect(fault?.code).toBe('host-unsupported');
    expect(fault?.message).toContain('a program of the build stopped on an instruction');
    expect(fault?.fix).toContain('Rosetta');
  });

  it('names the emulation of Linux for 132 on Linux', () =>
  {
    const fault = findContainerHostFault({
      end: { kind: 'exited', exitCode: 1 },
      failedActionExitCodes: [132],
      platform: 'linux',
      commandText: 'bell check',
    });

    expect(fault?.fix).toContain('QEMU');
  });

  it.each<{ title: string; exitCode: number; failedActionExitCodes: number[]; message: string; }>([
    { title: '137 of the run', exitCode: 137, failedActionExitCodes: [], message: KILLED_MESSAGE },
    { title: '137 of an action', exitCode: 1, failedActionExitCodes: [1, 137], message: KILLED_MESSAGE },
    {
      title: '137 of an action over 33 of the run',
      exitCode: 33,
      failedActionExitCodes: [137],
      message: KILLED_MESSAGE,
    },
    {
      title: '33 of the run',
      exitCode: 33,
      failedActionExitCodes: [],
      message: 'In the container, Bazel ran out of memory.',
    },
    {
      title: '37 of the run',
      exitCode: 37,
      failedActionExitCodes: [],
      message: 'In the container, Bazel ended abnormally.',
    },
  ])('says what ended for $title and names the memory of Docker in the fix', (testCase) =>
  {
    const fault = findContainerHostFault({
      end: { kind: 'exited', exitCode: testCase.exitCode },
      failedActionExitCodes: testCase.failedActionExitCodes,
      platform: 'darwin',
      commandText: 'bell check',
    });

    expect(fault?.code).toBe('docker-build-aborted');
    expect(fault?.message).toBe(testCase.message);
    expect(fault?.fix).toContain('16 GiB');
    expect(fault?.fix).toContain('a second `bell check` of the same project');
  });
});

describe('findContainerTrialHostFault', () =>
{
  const findSpecTrialHostFault = (end: ChildProcessEnd): ReturnType<typeof findContainerTrialHostFault> =>
  {
    return findContainerTrialHostFault({ end: end, platform: 'darwin', commandText: 'bell prove' });
  };

  it.each<{ end: ChildProcessEnd; }>([
    { end: { kind: 'exited', exitCode: 1 } },
    { end: { kind: 'exited', exitCode: 8 } },
    { end: { kind: 'exited', exitCode: 33 } },
    { end: { kind: 'exited', exitCode: 37 } },
    { end: { kind: 'killed', signal: 'SIGKILL' } },
  ])('names no fault for the end $end', (testCase) =>
  {
    expect(findSpecTrialHostFault(testCase.end)).toBeNull();
  });

  it.each([
    { exitCode: 132, code: 'host-unsupported', messagePart: 'the trial stopped on an instruction' },
    { exitCode: 137, code: 'docker-build-aborted', messagePart: 'In the container, the trial was killed.' },
  ])('names the fault $code for the code $exitCode', (testCase) =>
  {
    const fault = findSpecTrialHostFault({ kind: 'exited', exitCode: testCase.exitCode });

    expect(fault?.code).toBe(testCase.code);
    expect(fault?.message).toContain(testCase.messagePart);
  });
});
