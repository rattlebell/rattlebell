import { describe, expect, it } from 'vitest';

import type { PythonProbe } from './host.ts';

import { SPEC_AVX2_CPU_INFO_TEXT, SPEC_NO_AVX2_CPU_INFO_TEXT, specCommandTexts } from '../testing/compiler-host.ts';
import {
  buildPythonUnusableError,
  findAvx2Fault,
  formatPythonNotice,
  hostToCompilerRoute,
  isNativeCompilerHost,
} from './host.ts';

const USER = { userId: 1000, groupId: 1000 };
const PYTHON_FOUND: PythonProbe = { kind: 'found', executablePath: '/opt/python/bin/python3.13' };
const PYTHON_TOO_OLD = { kind: 'too-old', versionText: '3.10.12' } as const;
const PYTHON_MISSING = { kind: 'missing' } as const;

describe('isNativeCompilerHost', () =>
{
  it.each([
    { platform: 'linux', arch: 'x64', isNative: true },
    { platform: 'linux', arch: 'arm64', isNative: false },
    { platform: 'darwin', arch: 'x64', isNative: false },
  ])('answers $isNative for $platform/$arch', (testCase) =>
  {
    expect(isNativeCompilerHost(testCase)).toBe(testCase.isNative);
  });
});

describe('hostToCompilerRoute', () =>
{
  it('routes x86-64 Linux to the native compiler with the Python found, without user ids too', () =>
  {
    const route = hostToCompilerRoute({
      host: { platform: 'linux', arch: 'x64', user: null },
      python: PYTHON_FOUND,
      commandText: 'bell check',
    });

    expect(route).toEqual({
      success: true,
      value: { kind: 'native', pythonPath: '/opt/python/bin/python3.13' },
    });
  });

  it.each([PYTHON_TOO_OLD, PYTHON_MISSING])('routes x86-64 Linux to the container for a Python $kind', (python) =>
  {
    const route = hostToCompilerRoute({
      host: { platform: 'linux', arch: 'x64', user: USER },
      python: python,
      commandText: 'bell check',
    });

    expect(route).toEqual({ success: true, value: { kind: 'container', user: USER, cause: 'python-missing' } });
  });

  it.each([
    { platform: 'darwin', arch: 'arm64' },
    { platform: 'darwin', arch: 'x64' },
    { platform: 'linux', arch: 'arm64' },
  ])('routes $platform/$arch to the container with the user of the host', (testCase) =>
  {
    const route = hostToCompilerRoute({
      host: { ...testCase, user: USER },
      python: null,
      commandText: 'bell check',
    });

    expect(route).toEqual({ success: true, value: { kind: 'container', user: USER, cause: 'other-platform' } });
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
        host: { platform: testCase.platform, arch: testCase.arch, user: testCase.user },
        python: null,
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

describe('a machine without a Python for the compiler', () =>
{
  it('is told that the command goes through Docker, and how to do without', () =>
  {
    expect(formatPythonNotice(PYTHON_TOO_OLD, 'bell prove')).toBe(
      'The Rattle compiler needs Python 3.11 or later, and the `python3` on the PATH is Python 3.10.12, so bell prove runs it in Docker. Install Python 3.11 or later as `python3` to run it without Docker.',
    );
  });

  it('gets both ways as the fix where Docker does not answer either', () =>
  {
    expect(buildPythonUnusableError(PYTHON_MISSING, 'bell prove')).toEqual({
      code: 'host-unsupported',
      message:
        'bell prove runs the Rattle compiler with Python 3.11 or later, or in Docker; the PATH holds no `python3` that answers, and Docker does not answer.',
      fix: 'Install Python 3.11 or later as `python3`, or install and start Docker, then run `bell prove` again.',
    });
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
