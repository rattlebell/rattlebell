import type { BellError, BellResult } from '@rattlebell/contract/errors';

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

export type CompilerRouteContainer = {
  kind: 'container';
  user: HostUser;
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
};

// How this machine runs a program built for x86-64 Linux. It may do so itself where the compiler, for want of a Python,
// runs in a container.
export type ProgramRoute = ProgramRouteNative | ProgramRouteContainer;

// The commands that run the Rattle compiler on this machine.
export type CompilerCommandText = 'bell build' | 'bell run' | 'bell check' | 'bell prove';

const cpuFlagsLineExpression = /^flags\s*:(.*)$/mu;

const hasAvx2Flag = (cpuInfoText: string): boolean =>
{
  const flagsLine = cpuFlagsLineExpression.exec(cpuInfoText);

  const flags = flagsLine?.[1];

  if (flags === undefined)
  {
    return false;
  }

  return flags.trim().split(/\s+/u).includes('avx2');
};

type CompilerHost = {
  platform: string;
  arch: string;
};

// The Rattle compiler is an x86-64 Linux executable.
export const isNativeCompilerHost = (host: CompilerHost): boolean =>
{
  return host.platform === 'linux' && host.arch === 'x64';
};

// The route the Rattle compiler takes on this machine: native on x86-64 Linux with Python, a container on macOS, on
// Linux of any other architecture, and on x86-64 Linux without Python, and else the error that says why it cannot run.
export const hostToCompilerRoute = (params: {
  host: CompilerHost & { user: HostUser | null; };
  // Null where isNativeCompilerHost is false, since the container brings its own Python.
  python: PythonProbe | null;
  commandText: CompilerCommandText;
}): BellResult<CompilerRoute> =>
{
  if (params.python?.kind === 'found')
  {
    return { success: true, value: { kind: 'native', pythonPath: params.python.executablePath } };
  }

  if ((params.host.platform === 'darwin' || params.host.platform === 'linux') && params.host.user !== null)
  {
    return { success: true, value: { kind: 'container', user: params.host.user, pythonFault: params.python } };
  }

  return {
    success: false,
    error: {
      code: 'host-unsupported',
      message:
        `${params.commandText} cannot run the Rattle compiler on this machine, which is ${params.host.platform}/${params.host.arch}.`,
      fix: `Run \`${params.commandText}\` on macOS, on Linux, or on an x86-64 Linux machine with AVX2.`,
    },
  };
};

export const compilerRouteToProgramRoute = (route: CompilerRoute, host: CompilerHost): ProgramRoute =>
{
  return route.kind === 'native' || isNativeCompilerHost(host)
    ? { kind: 'native' }
    : { kind: 'container', user: route.user };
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
  if (cpuInfoText !== null && hasAvx2Flag(cpuInfoText))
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
