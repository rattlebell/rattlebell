import { rattleRevisionSchema } from '@rattlebell/contract/toolchains';
import { describe, expect, it } from 'vitest';

import { SPEC_AVX2_CPU_INFO_TEXT, SPEC_NO_AVX2_CPU_INFO_TEXT, specCommandTexts } from '../testing/compiler-host.ts';
import { SPEC_RATTLE_REVISION } from '../testing/index-versions.ts';
import { findAvx2Fault, findTestedToolchainHostFault, getProjectToolchain, hostToCompilerRoute } from './host.ts';

const USER = { userId: 1000, groupId: 1000 };

describe('hostToCompilerRoute', () =>
{
  it('routes x86-64 Linux to the native compiler, without user ids too', () =>
  {
    expect(hostToCompilerRoute({ platform: 'linux', arch: 'x64', user: null, commandText: 'bell check' }))
      .toEqual({ success: true, value: { kind: 'native' } });
  });

  it.each([
    { platform: 'darwin', arch: 'arm64' },
    { platform: 'darwin', arch: 'x64' },
    { platform: 'linux', arch: 'arm64' },
  ])('routes $platform/$arch to the container with the user of the host', (testCase) =>
  {
    const route = hostToCompilerRoute({
      platform: testCase.platform,
      arch: testCase.arch,
      user: USER,
      commandText: 'bell check',
    });

    expect(route).toEqual({ success: true, value: { kind: 'container', user: USER } });
  });

  it.each([
    { platform: 'win32', arch: 'x64', user: USER, machine: 'win32/x64' },
    { platform: 'win32', arch: 'arm64', user: USER, machine: 'win32/arm64' },
    { platform: 'darwin', arch: 'arm64', user: null, machine: 'darwin/arm64' },
    { platform: 'linux', arch: 'arm64', user: null, machine: 'linux/arm64' },
  ])('refuses $machine, names it, and names the hosts that run each command', (testCase) =>
  {
    for (const commandText of specCommandTexts)
    {
      const route = hostToCompilerRoute({
        platform: testCase.platform,
        arch: testCase.arch,
        user: testCase.user,
        commandText: commandText,
      });

      expect(route).toEqual({
        success: false,
        error: {
          code: 'host-unsupported',
          message: `${commandText} cannot run the Rattle compiler on this machine, which is ${testCase.machine}.`,
          fix: `Run \`${commandText}\` on macOS, on Linux, or on an x86-64 Linux machine with AVX2.`,
        },
      });
    }
  });
});

describe('findTestedToolchainHostFault', () =>
{
  it('finds no fault on an Apple silicon Mac', () =>
  {
    expect(findTestedToolchainHostFault({ platform: 'darwin', arch: 'arm64', target: 'aarch64-darwin' })).toBeNull();
  });

  it.each([
    { platform: 'darwin', arch: 'x64' },
    { platform: 'linux', arch: 'arm64' },
    { platform: 'linux', arch: 'x64' },
    { platform: 'win32', arch: 'arm64' },
  ])('answers host-unsupported on $platform/$arch, and names the build without --target', (testCase) =>
  {
    const fault = findTestedToolchainHostFault({ ...testCase, target: 'aarch64-darwin' });

    expect(fault?.code).toBe('host-unsupported');
    expect(fault?.message).toContain(`${testCase.platform}/${testCase.arch}`);
    expect(fault?.fix).toContain('without --target');
  });
});

describe('getProjectToolchain', () =>
{
  it('names the pinned Rattle on the target every host compiles for', () =>
  {
    const rattle = rattleRevisionSchema.parse(SPEC_RATTLE_REVISION);

    expect(getProjectToolchain({ rattle: rattle })).toEqual({ rattle: rattle, target: 'x86_64-linux' });
  });

  it('names no toolchain for a project without a pin', () =>
  {
    expect(getProjectToolchain({ rattle: null })).toBeNull();
  });
});

describe('findAvx2Fault', () =>
{
  it('finds no fault on a CPU with AVX2', () =>
  {
    expect(findAvx2Fault(SPEC_AVX2_CPU_INFO_TEXT, 'bell build')).toBeNull();
  });

  it.each([
    { cpuInfoText: SPEC_NO_AVX2_CPU_INFO_TEXT, title: 'flags without avx2' },
    { cpuInfoText: 'processor\t: 0\n', title: 'no flags line' },
    { cpuInfoText: null, title: 'an unreadable /proc/cpuinfo' },
  ])('answers host-unsupported for $title, with the fix that a container does not help', (testCase) =>
  {
    const fault = findAvx2Fault(testCase.cpuInfoText, 'bell build');

    expect(fault?.code).toBe('host-unsupported');
    expect(fault?.message).toContain('without AVX2');
    expect(fault?.fix).toContain('a container shares the CPU of this machine');
  });

  it.each(specCommandTexts)('names %s in its message and its fix', (commandText) =>
  {
    expect(findAvx2Fault(SPEC_NO_AVX2_CPU_INFO_TEXT, commandText)).toEqual({
      code: 'host-unsupported',
      message:
        `${commandText} runs the Rattle compiler, which runs on x86-64 Linux with AVX2 only, and this machine is x86-64 Linux without AVX2.`,
      fix:
        `Run \`${commandText}\` on an x86-64 Linux machine with AVX2: a container shares the CPU of this machine, so it does not help.`,
    });
  });
});
