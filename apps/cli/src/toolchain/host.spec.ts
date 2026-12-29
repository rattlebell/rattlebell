import { describe, expect, it } from 'vitest';

import type { PythonProbe } from './host.ts';

import { getSpecError } from '../testing/bell-result.ts';
import { SPEC_AVX2_CPU_INFO_TEXT, SPEC_NO_AVX2_CPU_INFO_TEXT } from '../testing/compiler-host.ts';
import {
  buildPythonUnusableError,
  findAvx2Fault,
  findMacHostFault,
  findNativeProgramMachine,
  findProgramMachine,
  formatPythonNotice,
  hostToCompilerRoute,
  isNativeCompilerHost,
  pythonToMacRoute,
  targetToProgramRoute,
} from './host.ts';

const WINDOWS_COMPILER_FIX =
  'Run `bell check` on macOS, on Linux, or on Windows on x86-64. Linux in WSL2 on this machine may run it too, which nobody has tested yet.';
const OTHER_COMPILER_FIX = 'Run `bell check` on macOS, on Linux, or on an x86-64 Linux machine with AVX2.';
const PROGRAM_MACHINE_FIX = 'Run the command on x86-64 Linux with AVX2 or on a Mac with Apple silicon.';

const USER = { userId: 1000, groupId: 1000 };
const NONROOT_USER = { userId: 65_532, groupId: 65_532 };
const foundPython: PythonProbe = { kind: 'found', executablePath: '/opt/python/bin/python3.13' };
const tooOldPython = { kind: 'too-old', versionText: '3.10.12' } as const;
const missingPython = { kind: 'missing' } as const;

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
      python: foundPython,
      commandText: 'bell check',
    });

    expect(route).toEqual({
      success: true,
      value: { kind: 'native', pythonPath: '/opt/python/bin/python3.13' },
    });
  });

  it.each([tooOldPython, missingPython])('routes x86-64 Linux to the container for a Python $kind', (python) =>
  {
    const route = hostToCompilerRoute({
      host: { platform: 'linux', arch: 'x64', user: USER },
      python: python,
      commandText: 'bell check',
    });

    expect(route).toEqual({
      success: true,
      value: {
        kind: 'container',
        user: USER,
        imagePull: 'missing',
        toolchainPlace: 'folder',
        pythonFault: python,
      },
    });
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

    expect(route).toEqual({
      success: true,
      value: {
        kind: 'container',
        user: USER,
        imagePull: 'missing',
        toolchainPlace: 'folder',
        pythonFault: null,
      },
    });
  });

  it.each([null, USER])('routes Windows on x86-64 to the container with a volume, as nonroot and not as %j', (user) =>
  {
    const route = hostToCompilerRoute({
      host: { platform: 'win32', arch: 'x64', user: user },
      python: null,
      commandText: 'bell check',
    });

    expect(route).toEqual({
      success: true,
      value: {
        kind: 'container',
        user: NONROOT_USER,
        imagePull: 'missing',
        toolchainPlace: 'volume',
        pythonFault: null,
      },
    });
  });

  it.each([
    { platform: 'win32', arch: 'arm64', user: USER, machine: 'win32/arm64', fix: WINDOWS_COMPILER_FIX },
    { platform: 'darwin', arch: 'arm64', user: null, machine: 'darwin/arm64', fix: OTHER_COMPILER_FIX },
    { platform: 'linux', arch: 'arm64', user: null, machine: 'linux/arm64', fix: OTHER_COMPILER_FIX },
  ])('refuses $machine, names it, and names the hosts that run the command', (testCase) =>
  {
    const route = hostToCompilerRoute({
      host: { platform: testCase.platform, arch: testCase.arch, user: testCase.user },
      python: null,
      commandText: 'bell check',
    });

    expect(route).toEqual({
      success: false,
      error: {
        code: 'host-unsupported',
        message: `bell check cannot run the Rattle compiler on this machine, which is ${testCase.machine}.`,
        fix: testCase.fix,
      },
    });
  });
});

describe('findMacHostFault', () =>
{
  const commandText = 'bell build --target aarch64-darwin';

  it('finds no fault on a Mac with Apple silicon', () =>
  {
    expect(findMacHostFault({ platform: 'darwin', arch: 'arm64' }, commandText)).toBeNull();
  });

  it.each(['linux', 'win32'])('sends any other machine to the build for x86-64 Linux, such as %s/x64', (platform) =>
  {
    expect(findMacHostFault({ platform: platform, arch: 'x64' }, commandText)).toEqual({
      code: 'host-unsupported',
      message:
        `bell build --target aarch64-darwin runs on a Mac with Apple silicon alone, and this machine is ${platform}/x64.`,
      fix: 'Leave out --target to build for x86-64 Linux, or run the command on a Mac with Apple silicon.',
    });
  });

  it('names no build on Windows on ARM itself, and WSL2 for the build without --target alone', () =>
  {
    expect(findMacHostFault({ platform: 'win32', arch: 'arm64' }, commandText)?.fix).toBe(
      'Run the command on a Mac with Apple silicon, which nothing else replaces. Without --target it builds for x86-64 Linux, but on macOS, on Linux, or on Windows on x86-64 alone. Linux in WSL2 on this machine may run it too, which nobody has tested yet.',
    );
  });

  it('names the Node.js for Intel, which hides the processor of a Mac', () =>
  {
    const fault = findMacHostFault({ platform: 'darwin', arch: 'x64' }, commandText);

    expect(fault?.message).toContain('this machine is darwin/x64');
    expect(fault?.fix).toContain('run `bell` with a Node.js for arm64');
  });
});

describe('pythonToMacRoute', () =>
{
  const commandText = 'bell run --target aarch64-darwin';

  it('takes the Python found', () =>
  {
    expect(pythonToMacRoute({ python: foundPython, commandText: commandText, otherWayText: null })).toEqual({
      success: true,
      value: { kind: 'native', pythonPath: '/opt/python/bin/python3.13' },
    });
  });

  it('names the way of the command without a Python behind the install, where it has one', () =>
  {
    const route = pythonToMacRoute({
      python: missingPython,
      commandText: commandText,
      otherWayText: 'Leave out --target.',
    });

    expect(getSpecError(route).fix).toBe(
      'Install Python 3.11 or later as `python3`, then run `bell run --target aarch64-darwin` again. Leave out --target.',
    );
  });

  it.each([
    { python: tooOldPython, fault: 'the `python3` on the PATH is Python 3.10.12' },
    { python: missingPython, fault: 'the PATH holds no `python3` that answers' },
  ])('refuses a Python $python.kind, since no container stands in for it', (testCase) =>
  {
    expect(pythonToMacRoute({ python: testCase.python, commandText: commandText, otherWayText: null })).toEqual({
      success: false,
      error: {
        code: 'host-unsupported',
        message:
          `bell run --target aarch64-darwin runs the Rattle compiler with Python 3.11 or later, and ${testCase.fault}.`,
        fix: 'Install Python 3.11 or later as `python3`, then run `bell run --target aarch64-darwin` again.',
      },
    });
  });
});

describe('a machine without a Python for the compiler', () =>
{
  it('is told that the command goes through Docker, and how to do without', () =>
  {
    expect(formatPythonNotice(tooOldPython, 'bell prove')).toBe(
      'The Rattle compiler needs Python 3.11 or later, and the `python3` on the PATH is Python 3.10.12, so bell prove runs it in Docker. Install Python 3.11 or later as `python3` to run it without Docker.',
    );
  });

  it('gets both ways as the fix where Docker does not answer either', () =>
  {
    expect(buildPythonUnusableError(missingPython, 'bell prove')).toEqual({
      code: 'host-unsupported',
      message:
        'bell prove runs the Rattle compiler with Python 3.11 or later, or in Docker; the PATH holds no `python3` that answers, and Docker does not answer.',
      fix: 'Install Python 3.11 or later as `python3`, or install and start Docker, then run `bell prove` again.',
    });
  });
});

describe('findNativeProgramMachine', () =>
{
  it('runs the programs for x86-64 Linux on x86-64 Linux with AVX2', () =>
  {
    expect(findNativeProgramMachine({ platform: 'linux', arch: 'x64' }, SPEC_AVX2_CPU_INFO_TEXT)).toEqual({
      kind: 'runs',
      targets: ['x86_64-linux'],
    });
  });

  it('runs the programs for a Mac on Apple silicon, whose CPU nobody reads', () =>
  {
    expect(findNativeProgramMachine({ platform: 'darwin', arch: 'arm64' }, null)).toEqual({
      kind: 'runs',
      targets: ['aarch64-darwin'],
    });
  });

  it.each([
    { title: 'x86-64 Linux without AVX2', cpuInfoText: SPEC_NO_AVX2_CPU_INFO_TEXT },
    { title: 'x86-64 Linux whose CPU cannot be read', cpuInfoText: null },
  ])('neither runs nor builds one on $title, as the compiler refuses it', (testCase) =>
  {
    expect(findNativeProgramMachine({ platform: 'linux', arch: 'x64' }, testCase.cpuInfoText)).toEqual({
      kind: 'neither',
      reason: 'this machine is x86-64 Linux without AVX2, which published programs need',
      runElsewhereFix: PROGRAM_MACHINE_FIX,
    });
  });

  it.each([
    {
      platform: 'linux',
      arch: 'arm64',
      reason: 'this machine is Linux on arm64, and published programs for Linux run on x86-64 alone',
    },
    {
      platform: 'darwin',
      arch: 'x64',
      reason:
        'this is a Mac with an Intel processor, or one with Apple silicon whose `bell` runs on a Node.js for Intel in place of one for arm64',
    },
    {
      platform: 'win32',
      arch: 'x64',
      reason: 'this machine is Windows, and no published program is one for Windows',
    },
  ])('only builds on $platform/$arch and says why it runs none', (testCase) =>
  {
    expect(findNativeProgramMachine(testCase, null)).toEqual({ kind: 'builds-only', reason: testCase.reason });
  });

  it.each([
    {
      platform: 'win32',
      arch: 'arm64',
      reason: 'this machine is Windows, and no published program is one for Windows',
    },
    {
      platform: 'freebsd',
      arch: 'x64',
      reason: 'this machine is freebsd/x64, for which there are no published programs',
    },
  ])('neither runs nor builds one on $platform/$arch, and names machines that run it', (testCase) =>
  {
    expect(findNativeProgramMachine(testCase, null)).toEqual({
      kind: 'neither',
      reason: testCase.reason,
      runElsewhereFix: PROGRAM_MACHINE_FIX,
    });
  });
});

describe('findProgramMachine and targetToProgramRoute', () =>
{
  const containerRoute = { kind: 'container', user: USER, imagePull: 'missing', hostSystem: 'posix' };

  it.each([
    {
      title: 'the proved file in Docker before a build on Apple silicon',
      host: { platform: 'darwin', arch: 'arm64', user: USER },
      cpuInfoText: null,
      targets: ['x86_64-linux', 'aarch64-darwin'],
      routes: [containerRoute, { kind: 'native' }],
    },
    {
      title: 'the proved file in Docker on a Mac with an Intel processor',
      host: { platform: 'darwin', arch: 'x64', user: USER },
      cpuInfoText: null,
      targets: ['x86_64-linux'],
      routes: [containerRoute],
    },
    {
      title: 'the proved file in Docker on Linux of another processor',
      host: { platform: 'linux', arch: 'arm64', user: USER },
      cpuInfoText: null,
      targets: ['x86_64-linux'],
      routes: [containerRoute],
    },
    {
      title: 'the proved file in Docker on Windows on x86-64',
      host: { platform: 'win32', arch: 'x64', user: null },
      cpuInfoText: null,
      targets: ['x86_64-linux'],
      routes: [{ ...containerRoute, user: NONROOT_USER, hostSystem: 'windows' }],
    },
    {
      title: 'the proved file without Docker on x86-64 Linux',
      host: { platform: 'linux', arch: 'x64', user: USER },
      cpuInfoText: SPEC_AVX2_CPU_INFO_TEXT,
      targets: ['x86_64-linux'],
      routes: [{ kind: 'native' }],
    },
  ])('runs $title', (testCase) =>
  {
    const machine = findProgramMachine(testCase.host, testCase.cpuInfoText);

    expect(machine).toEqual({ kind: 'runs', targets: testCase.targets });
    expect(machine.kind === 'runs' && machine.targets.map((target) => targetToProgramRoute(target, testCase.host)))
      .toEqual(testCase.routes);
  });

  it.each([
    {
      title: 'x86-64 Linux without AVX2, whose CPU a container shares',
      host: { platform: 'linux', arch: 'x64', user: USER },
      kind: 'neither',
    },
    { title: 'Windows on ARM', host: { platform: 'win32', arch: 'arm64', user: USER }, kind: 'neither' },
    {
      title: 'Linux of another processor without user ids',
      host: { platform: 'linux', arch: 'arm64', user: null },
      kind: 'builds-only',
    },
  ])('runs none on $title', (testCase) =>
  {
    expect(findProgramMachine(testCase.host, SPEC_NO_AVX2_CPU_INFO_TEXT).kind).toBe(testCase.kind);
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

  it('names the command in its message and its fix', () =>
  {
    expect(findAvx2Fault(SPEC_NO_AVX2_CPU_INFO_TEXT, 'bell check')).toEqual({
      code: 'host-unsupported',
      message:
        'bell check runs the Rattle compiler, which runs on x86-64 Linux with AVX2 only, and this machine is x86-64 Linux without AVX2.',
      fix:
        'Run `bell check` on an x86-64 Linux machine with AVX2: a container shares the CPU of this machine, so it does not help.',
    });
  });
});
