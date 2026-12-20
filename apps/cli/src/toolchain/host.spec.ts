import { describe, expect, it } from 'vitest';

import { findAvx2Fault, findNativeHostFault, hostToCompilerRoute } from './host.ts';

const AVX2_CPU_INFO_TEXT = 'processor\t: 0\nflags\t\t: fpu sse2 avx avx2 bmi2\n';
const AVX_CPU_INFO_TEXT = 'processor\t: 0\nflags\t\t: fpu sse2 avx\n';
const USER = { userId: 1000, groupId: 1000 };

describe('hostToCompilerRoute', () =>
{
  it('routes x86-64 Linux to the native compiler', () =>
  {
    expect(hostToCompilerRoute({ platform: 'linux', arch: 'x64', user: USER })).toEqual({ kind: 'native' });
  });

  it.each([
    { platform: 'darwin', arch: 'arm64' },
    { platform: 'darwin', arch: 'x64' },
    { platform: 'linux', arch: 'arm64' },
  ])('routes $platform/$arch to the container with the user of the host', (testCase) =>
  {
    const route = hostToCompilerRoute({ platform: testCase.platform, arch: testCase.arch, user: USER });

    expect(route).toEqual({ kind: 'container', user: USER });
  });

  it.each([
    { platform: 'win32', arch: 'x64', user: USER, machine: 'win32/x64' },
    { platform: 'win32', arch: 'arm64', user: USER, machine: 'win32/arm64' },
    { platform: 'darwin', arch: 'arm64', user: null, machine: 'darwin/arm64' },
    { platform: 'linux', arch: 'arm64', user: null, machine: 'linux/arm64' },
  ])('refuses $machine as unsupported, names it, and names the hosts that build', (testCase) =>
  {
    const route = hostToCompilerRoute({ platform: testCase.platform, arch: testCase.arch, user: testCase.user });

    expect(route).toEqual({
      kind: 'unsupported',
      error: {
        code: 'host-unsupported',
        message: `bell build cannot run the Rattle compiler on this machine, which is ${testCase.machine}.`,
        fix: 'Build on macOS, on Linux, or on an x86-64 Linux machine with AVX2.',
      },
    });
  });
});

describe('findAvx2Fault', () =>
{
  it('finds no fault on a CPU with AVX2', () =>
  {
    expect(findAvx2Fault(AVX2_CPU_INFO_TEXT, 'bell build')).toBeNull();
  });

  it.each([
    { cpuInfoText: AVX_CPU_INFO_TEXT, title: 'flags without avx2' },
    { cpuInfoText: 'processor\t: 0\n', title: 'no flags line' },
    { cpuInfoText: null, title: 'an unreadable /proc/cpuinfo' },
  ])('answers host-unsupported for $title, with the fix that a container does not help', (testCase) =>
  {
    const fault = findAvx2Fault(testCase.cpuInfoText, 'bell build');

    expect(fault?.code).toBe('host-unsupported');
    expect(fault?.message).toContain('without AVX2');
    expect(fault?.fix).toContain('a container shares the CPU of this machine');
  });

  it('names bell build in its message and its fix', () =>
  {
    expect(findAvx2Fault(AVX_CPU_INFO_TEXT, 'bell build')).toEqual({
      code: 'host-unsupported',
      message:
        'bell build runs the Rattle compiler, which runs on x86-64 Linux with AVX2 only, and this machine is x86-64 Linux without AVX2.',
      fix:
        'Build on an x86-64 Linux machine with AVX2: a container shares the CPU of this machine, so it does not help.',
    });
  });

  it('names bell check in its message and its fix', () =>
  {
    expect(findAvx2Fault(AVX_CPU_INFO_TEXT, 'bell check')).toEqual({
      code: 'host-unsupported',
      message:
        'bell check runs the Rattle compiler, which runs on x86-64 Linux with AVX2 only, and this machine is x86-64 Linux without AVX2.',
      fix:
        'Run `bell check` on an x86-64 Linux machine with AVX2: a container shares the CPU of this machine, so it does not help.',
    });
  });
});

describe('findNativeHostFault', () =>
{
  it('finds no fault on x86-64 Linux with AVX2', () =>
  {
    const fault = findNativeHostFault({
      platform: 'linux',
      arch: 'x64',
      cpuInfoText: AVX2_CPU_INFO_TEXT,
      commandText: 'bell check',
    });

    expect(fault).toBeNull();
  });

  it.each([
    { platform: 'darwin', arch: 'arm64' },
    { platform: 'darwin', arch: 'x64' },
    { platform: 'linux', arch: 'arm64' },
    { platform: 'win32', arch: 'x64' },
  ])('refuses $platform/$arch even with AVX2, naming the machine and the hosts that check', (testCase) =>
  {
    const fault = findNativeHostFault({
      platform: testCase.platform,
      arch: testCase.arch,
      cpuInfoText: AVX2_CPU_INFO_TEXT,
      commandText: 'bell check',
    });

    expect(fault).toEqual({
      code: 'host-unsupported',
      message:
        `bell check runs the Rattle compiler, which runs on x86-64 Linux with AVX2 only, and this machine is ${testCase.platform}/${testCase.arch}.`,
      fix: 'Run `bell check` on an x86-64 Linux machine with AVX2.',
    });
  });

  it('answers the AVX2 fault on x86-64 Linux without AVX2', () =>
  {
    const fault = findNativeHostFault({
      platform: 'linux',
      arch: 'x64',
      cpuInfoText: AVX_CPU_INFO_TEXT,
      commandText: 'bell check',
    });

    expect(fault).toEqual(findAvx2Fault(AVX_CPU_INFO_TEXT, 'bell check'));
  });
});
