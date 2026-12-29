import type { CompilerTarget } from '@rattlebell/contract/compilers';
import type { BellError, BellResult } from '@rattlebell/contract/errors';

import type { BuildCommand } from '../resolve/build-command.ts';
import type { ProgramMachine } from '../resolve/published-program.ts';

import { toolPythonText } from '@rattlebell/proof-system/tool-python';

export type HostUser = {
  userId: number;
  groupId: number;
};

type PythonProbeFound = {
  kind: 'found';
  // Absolute, the interpreter behind a `python3` that only picks one, which needs variables the tool does not get.
  executablePath: string;
};

type PythonProbeTooOld = {
  kind: 'too-old';
  // Such as "3.10.12".
  versionText: string;
};

type PythonProbeMissing = {
  kind: 'missing';
};

export type PythonUnusable = PythonProbeTooOld | PythonProbeMissing;

// What `python3` on the PATH is to the tool of the toolchain.
export type PythonProbe = PythonProbeFound | PythonUnusable;

export type CompilerRouteNative = {
  kind: 'native';
  pythonPath: string;
};

// What a run does about an image that is not on the machine: Docker downloads it, or refuses the run.
export type ImagePull = 'missing' | 'never';

export type CompilerRouteContainer = {
  kind: 'container';
  user: HostUser;
  imagePull: ImagePull;
  // Why a machine of x86-64 Linux does not run the compiler itself; null on any other machine, which never does.
  pythonFault: PythonUnusable | null;
};

export type CompilerRoute = CompilerRouteNative | CompilerRouteContainer;

type ProgramRouteNative = {
  kind: 'native';
};

type ProgramRouteContainer = {
  kind: 'container';
  user: HostUser;
  imagePull: ImagePull;
};

// How this machine runs the program of a build. It may run one for x86-64 Linux itself where the compiler, for want of a
// Python, runs in a container.
export type ProgramRoute = ProgramRouteNative | ProgramRouteContainer;

export type ProgramRouteKind = ProgramRoute['kind'];

// They run the Rattle compiler on a Mac alone.
type PublishedProgramCommandText = 'bell x' | 'bell add -g' | 'bell update -g';

// They read what changed with a compiler that is on this machine, as `bell capabilities` does, and go on without one.
export type ReviewingCommandText = 'bell add' | 'bell update';

// The commands that run the Rattle compiler on this machine, and bell fetch, which brings what they run it with.
export type CompilerCommandText =
  | BuildCommand['text']
  | 'bell fetch'
  | 'bell check'
  | 'bell prove'
  | 'bell mutate'
  | 'bell test'
  | 'bell fmt'
  | 'bell lint'
  | 'bell capabilities'
  | PublishedProgramCommandText;

const cpuFlagsLineExpression = /^flags\s*:(.*)$/mu;

// A CPU nobody can read, null, counts as one without AVX2.
const hasAvx2Flag = (cpuInfoText: string | null): boolean =>
{
  const flags = cpuInfoText === null ? undefined : cpuFlagsLineExpression.exec(cpuInfoText)?.[1];

  return flags !== undefined && flags.trim().split(/\s+/u).includes('avx2');
};

type CompilerHost = {
  platform: string;
  arch: string;
};

// Whether this machine runs the compiler of x86-64 Linux itself.
export const isNativeCompilerHost = (host: CompilerHost): boolean =>
{
  return host.platform === 'linux' && host.arch === 'x64';
};

// Whether bell runs the compiler of x86-64 Linux in Docker on this system, whatever the CPU.
const isContainerCompilerPlatform = (platform: string): boolean =>
{
  return platform === 'darwin' || platform === 'linux';
};

// Whether the hardware and the system of this machine let it build a program, whatever Python or Docker it lacks. x86-64
// Linux needs AVX2 with Docker too, since the container shares its CPU.
const canBuildProgram = (host: CompilerHost, cpuInfoText: string | null): boolean =>
{
  return isNativeCompilerHost(host) ? hasAvx2Flag(cpuInfoText) : isContainerCompilerPlatform(host.platform);
};

const WSL2_NOTE = 'Linux in WSL2 on this machine may run it too, which nobody has tested yet.';

type ContainerHost = CompilerHost & {
  user: HostUser | null;
};

// Whom a container for x86-64 Linux runs as on this machine; null where bell starts none.
const findContainerUser = (host: ContainerHost): HostUser | null =>
{
  return isContainerCompilerPlatform(host.platform) ? host.user : null;
};

// The route the compiler of x86-64 Linux takes on this machine: native on x86-64 Linux with Python, a container on macOS, on
// Linux of any other architecture, and on x86-64 Linux without Python, and else the error that says why it cannot run.
export const hostToCompilerRoute = (params: {
  host: ContainerHost;
  // Null where isNativeCompilerHost is false, since the container brings its own Python.
  python: PythonProbe | null;
  commandText: CompilerCommandText;
}): BellResult<CompilerRoute> =>
{
  if (params.python?.kind === 'found')
  {
    return { success: true, value: { kind: 'native', pythonPath: params.python.executablePath } };
  }

  const containerUser = findContainerUser(params.host);

  if (containerUser !== null)
  {
    return {
      success: true,
      value: { kind: 'container', user: containerUser, imagePull: 'missing', pythonFault: params.python },
    };
  }

  return {
    success: false,
    error: {
      code: 'host-unsupported',
      message:
        `${params.commandText} cannot run the Rattle compiler on this machine, which is ${params.host.platform}/${params.host.arch}.`,
      fix: params.host.platform === 'win32'
        ? `Run \`${params.commandText}\` on macOS or on Linux. ${WSL2_NOTE}`
        : `Run \`${params.commandText}\` on macOS, on Linux, or on an x86-64 Linux machine with AVX2.`,
    },
  };
};

export const compilerRouteToProgramRoute = (route: CompilerRoute, host: CompilerHost): ProgramRoute =>
{
  return route.kind === 'native' || isNativeCompilerHost(host)
    ? { kind: 'native' }
    : { kind: 'container', user: route.user, imagePull: route.imagePull };
};

// How this machine runs a published program for the target, one of those findProgramMachine names.
export const targetToProgramRoute = (target: CompilerTarget, host: ContainerHost): ProgramRoute =>
{
  if (target === 'aarch64-darwin' || isNativeCompilerHost(host))
  {
    return { kind: 'native' };
  }

  const containerUser = findContainerUser(host);

  if (containerUser === null)
  {
    throw new Error(`This machine, ${host.platform}/${host.arch}, runs no program for ${target}.`);
  }

  return { kind: 'container', user: containerUser, imagePull: 'missing' };
};

const formatPythonFault = (python: PythonUnusable): string =>
{
  switch (python.kind)
  {
    case 'too-old':
      return `the \`python3\` on the PATH is Python ${python.versionText}`;
    case 'missing':
      return 'the PATH holds no `python3` that answers';
  }
};

const formatMacHostFix = (platform: string): string =>
{
  switch (platform)
  {
    case 'darwin':
      // A Node.js for Intel names its own processor, whatever the one of the Mac is.
      return 'On a Mac with Apple silicon, run `bell` with a Node.js for arm64. On one with an Intel processor, leave out --target to build for x86-64 Linux in Docker.';
    case 'win32':
      return `Run the command on a Mac with Apple silicon, which nothing else replaces. Without --target it builds for x86-64 Linux, but on macOS or on Linux alone. ${WSL2_NOTE}`;
    default:
      return 'Leave out --target to build for x86-64 Linux, or run the command on a Mac with Apple silicon.';
  }
};

// Null on a machine that runs the compiler of a Mac and what it builds, which nothing but such a Mac does.
export const findMacHostFault = (host: CompilerHost, commandText: CompilerCommandText): BellError | null =>
{
  if (host.platform === 'darwin' && host.arch === 'arm64')
  {
    return null;
  }

  return {
    code: 'host-unsupported',
    message:
      `${commandText} runs on a Mac with Apple silicon alone, and this machine is ${host.platform}/${host.arch}.`,
    fix: formatMacHostFix(host.platform),
  };
};

// The one route the compiler of a Mac takes, since no container runs it.
export const pythonToMacRoute = (params: {
  python: PythonProbe;
  commandText: CompilerCommandText;
  // How the command goes on without a Python, as a sentence; null for one that has no such way.
  otherWayText: string | null;
}): BellResult<CompilerRouteNative> =>
{
  if (params.python.kind === 'found')
  {
    return { success: true, value: { kind: 'native', pythonPath: params.python.executablePath } };
  }

  const installFix = `Install ${toolPythonText} as \`python3\`, then run \`${params.commandText}\` again.`;

  return {
    success: false,
    error: {
      code: 'host-unsupported',
      message: `${params.commandText} runs the Rattle compiler with ${toolPythonText}, and ${
        formatPythonFault(params.python)
      }.`,
      fix: params.otherWayText === null ? installFix : `${installFix} ${params.otherWayText}`,
    },
  };
};

// For a machine that runs the compiler itself once it has a Python, and until then in Docker.
export const formatPythonNotice = (python: PythonUnusable, commandText: CompilerCommandText): string =>
{
  return `The Rattle compiler needs ${toolPythonText}, and ${
    formatPythonFault(python)
  }, so ${commandText} runs it in Docker. Install ${toolPythonText} as \`python3\` to run it without Docker.`;
};

// For the same machine where Docker does not answer either.
export const buildPythonUnusableError = (python: PythonUnusable, commandText: CompilerCommandText): BellError =>
{
  return {
    code: 'host-unsupported',
    message: `${commandText} runs the Rattle compiler with ${toolPythonText}, or in Docker; ${
      formatPythonFault(python)
    }, and Docker does not answer.`,
    fix: `Install ${toolPythonText} as \`python3\`, or install and start Docker, then run \`${commandText}\` again.`,
  };
};

// Null when the CPU of an x86-64 Linux machine runs the Rattle compiler natively, else the error that says why not.
export const findAvx2Fault = (cpuInfoText: string | null, commandText: CompilerCommandText): BellError | null =>
{
  if (hasAvx2Flag(cpuInfoText))
  {
    return null;
  }

  return {
    code: 'host-unsupported',
    message:
      `${commandText} runs the Rattle compiler, which runs on x86-64 Linux with AVX2 only, and this machine is x86-64 Linux without AVX2.`,
    fix:
      `Run \`${commandText}\` on an x86-64 Linux machine with AVX2: a container shares the CPU of this machine, so it does not help.`,
  };
};

const PROGRAM_MACHINE_FIX = 'Run the command on x86-64 Linux with AVX2 or on a Mac with Apple silicon.';

// For a machine that starts no published program itself.
const formatNoProgramReason = (host: CompilerHost): string =>
{
  if (isNativeCompilerHost(host))
  {
    return 'this machine is x86-64 Linux without AVX2, which published programs need';
  }

  switch (host.platform)
  {
    case 'darwin':
      // A Node.js for Intel names its own processor, whatever the one of the Mac is.
      return 'this is a Mac with an Intel processor, or one with Apple silicon whose `bell` runs on a Node.js for Intel in place of one for arm64';
    case 'linux':
      return `this machine is Linux on ${host.arch}, and published programs for Linux run on x86-64 alone`;
    case 'win32':
      return 'this machine is Windows, for which there are no published programs';
    default:
      return `this machine is ${host.platform}/${host.arch}, for which there are no published programs`;
  }
};

// Which published programs this machine starts itself, as a link to a program does. One it runs in Docker alone is none of
// them.
export const findNativeProgramMachine = (host: CompilerHost, cpuInfoText: string | null): ProgramMachine =>
{
  if (isNativeCompilerHost(host) && hasAvx2Flag(cpuInfoText))
  {
    return { kind: 'runs', targets: ['x86_64-linux'] };
  }

  if (host.platform === 'darwin' && host.arch === 'arm64')
  {
    return { kind: 'runs', targets: ['aarch64-darwin'] };
  }

  const reason = formatNoProgramReason(host);

  if (canBuildProgram(host, cpuInfoText))
  {
    return { kind: 'builds-only', reason: reason };
  }

  return {
    kind: 'neither',
    reason: reason,
    // On another processor, Linux in WSL2 runs no published program either.
    runElsewhereFix: host.platform === 'win32' && host.arch === 'x64'
      ? `${PROGRAM_MACHINE_FIX} ${WSL2_NOTE}`
      : PROGRAM_MACHINE_FIX,
  };
};

// Which published programs this machine runs, itself or in Docker: the proved file for x86-64 Linux before a build for the
// machine. Docker shares the processor, so it helps no x86-64 Linux without AVX2.
export const findProgramMachine = (host: ContainerHost, cpuInfoText: string | null): ProgramMachine =>
{
  const nativeMachine = findNativeProgramMachine(host, cpuInfoText);

  if (isNativeCompilerHost(host) || findContainerUser(host) === null)
  {
    return nativeMachine;
  }

  return {
    kind: 'runs',
    targets: ['x86_64-linux', ...(nativeMachine.kind === 'runs' ? nativeMachine.targets : [])],
  };
};
