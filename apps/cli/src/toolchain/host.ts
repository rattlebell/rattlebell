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

// The route the Rattle compiler, an x86-64 Linux executable, takes on this machine: native on x86-64 Linux, a
// container on macOS and on Linux of any other architecture, and else the error that says why it cannot run here.
export const hostToCompilerRoute = (params: {
  platform: string;
  arch: string;
  user: HostUser | null;
}): CompilerRoute =>
{
  if (params.platform === 'linux' && params.arch === 'x64')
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
export const findAvx2Fault = (cpuInfoText: string | null): BellError | null =>
{
  if (cpuInfoText !== null && hasAvx2Flag(cpuInfoText))
  {
    return null;
  }

  return {
    code: 'host-unsupported',
    message:
      'bell build runs the Rattle compiler, which runs on x86-64 Linux with AVX2 only, and this machine is x86-64 Linux without AVX2.',
    fix: 'Build on an x86-64 Linux machine with AVX2: a container shares the CPU of this machine, so it does not help.',
  };
};
