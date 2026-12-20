import type { BellError } from '@rattlebell/contract/errors';

export type HostUser = {
  userId: number;
  groupId: number;
};

export type CompilerRouteNative = {
  kind: 'native';
};

export type CompilerRouteContainer = {
  kind: 'container';
  user: HostUser;
};

export type CompilerRouteUnsupported = {
  kind: 'unsupported';
  error: BellError;
};

export type CompilerRoute = CompilerRouteNative | CompilerRouteContainer | CompilerRouteUnsupported;

// The commands that run the Rattle compiler on this machine.
export type CompilerCommandText = 'bell build' | 'bell check';

// Completes the fix of a host fault: where the command runs the compiler natively.
const nativeHostAdvice = {
  'bell build': 'Build on an x86-64 Linux machine with AVX2',
  'bell check': 'Run `bell check` on an x86-64 Linux machine with AVX2',
} as const satisfies Record<CompilerCommandText, string>;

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

// The Rattle compiler is an x86-64 Linux executable.
const isNativeCompilerHost = (params: { platform: string; arch: string; }): boolean =>
{
  return params.platform === 'linux' && params.arch === 'x64';
};

// The route the Rattle compiler takes on this machine: native on x86-64 Linux, a container on macOS and on Linux of
// any other architecture, and else the error that says why it cannot run here.
export const hostToCompilerRoute = (params: {
  platform: string;
  arch: string;
  user: HostUser | null;
}): CompilerRoute =>
{
  if (isNativeCompilerHost(params))
  {
    return { kind: 'native' };
  }

  if ((params.platform === 'darwin' || params.platform === 'linux') && params.user !== null)
  {
    return { kind: 'container', user: params.user };
  }

  return {
    kind: 'unsupported',
    error: {
      code: 'host-unsupported',
      message: `bell build cannot run the Rattle compiler on this machine, which is ${params.platform}/${params.arch}.`,
      fix: 'Build on macOS, on Linux, or on an x86-64 Linux machine with AVX2.',
    },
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
    fix: `${nativeHostAdvice[commandText]}: a container shares the CPU of this machine, so it does not help.`,
  };
};

// Null when the machine runs the Rattle compiler natively, for a command that has no container route, else the error
// that says why it does not.
export const findNativeHostFault = (params: {
  platform: string;
  arch: string;
  cpuInfoText: string | null;
  commandText: CompilerCommandText;
}): BellError | null =>
{
  if (!isNativeCompilerHost(params))
  {
    return {
      code: 'host-unsupported',
      message:
        `${params.commandText} runs the Rattle compiler, which runs on x86-64 Linux with AVX2 only, and this machine is ${params.platform}/${params.arch}.`,
      fix: `${nativeHostAdvice[params.commandText]}.`,
    };
  }

  return findAvx2Fault(params.cpuInfoText, params.commandText);
};
