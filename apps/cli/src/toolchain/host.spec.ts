import { describe, expect, it } from 'vitest';

import type { CompilerCommandText } from './host.ts';

import { findHostFault } from './host.ts';

const AVX2_CPU_INFO_TEXT = 'processor\t: 0\nflags\t\t: fpu sse2 avx avx2 bmi2\n';
const AVX_CPU_INFO_TEXT = 'processor\t: 0\nflags\t\t: fpu sse2 avx\n';

describe('findHostFault', () =>
{
  it('accepts x86-64 Linux with AVX2', () =>
  {
    expect(
      findHostFault({ platform: 'linux', arch: 'x64', cpuInfoText: AVX2_CPU_INFO_TEXT, commandText: 'bell build' }),
    ).toBeNull();
  });

  it.each([
    { platform: 'darwin', arch: 'arm64', machine: 'darwin/arm64' },
    { platform: 'linux', arch: 'arm64', machine: 'linux/arm64' },
    { platform: 'win32', arch: 'x64', machine: 'win32/x64' },
  ])('refuses $machine and names it', ({ platform, arch, machine }) =>
  {
    const fault = findHostFault({
      platform: platform,
      arch: arch,
      cpuInfoText: AVX2_CPU_INFO_TEXT,
      commandText: 'bell build',
    });

    expect(fault?.code).toBe('host-unsupported');
    expect(fault?.message).toContain(`this machine is ${machine}.`);
  });

  it.each([
    { cpuInfoText: AVX_CPU_INFO_TEXT, case: 'flags without avx2' },
    { cpuInfoText: 'processor\t: 0\n', case: 'no flags line' },
    { cpuInfoText: null, case: 'an unreadable /proc/cpuinfo' },
  ])('refuses x86-64 Linux with $case as without AVX2', ({ cpuInfoText }) =>
  {
    const fault = findHostFault({
      platform: 'linux',
      arch: 'x64',
      cpuInfoText: cpuInfoText,
      commandText: 'bell build',
    });

    expect(fault?.code).toBe('host-unsupported');
    expect(fault?.message).toContain('without AVX2');
  });

  it('names the roadmap in its fix', () =>
  {
    const fault = findHostFault({ platform: 'darwin', arch: 'arm64', cpuInfoText: null, commandText: 'bell build' });

    expect(fault?.fix).toContain('https://rattlebell.com/roadmap');
  });

  it.each<{ commandText: CompilerCommandText; message: string; fix: string; }>([
    {
      commandText: 'bell build',
      message: 'bell build runs the Rattle compiler',
      fix: 'Build on an x86-64 Linux machine with AVX2.',
    },
    {
      commandText: 'bell check',
      message: 'bell check runs the Rattle compiler',
      fix: 'Run `bell check` on an x86-64 Linux machine with AVX2.',
    },
  ])('names $commandText in its message and its fix', (testCase) =>
  {
    const fault = findHostFault({
      platform: 'darwin',
      arch: 'arm64',
      cpuInfoText: null,
      commandText: testCase.commandText,
    });

    expect(fault?.message.startsWith(testCase.message)).toBe(true);
    expect(fault?.fix.startsWith(testCase.fix)).toBe(true);
  });
});
