import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { TestedToolchainTarget } from '@rattlebell/contract/toolchains';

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

export type CompilerRoute = CompilerRouteNative | CompilerRouteContainer;

// The commands that run the Rattle compiler on this machine.
export type CompilerCommandText = 'bell build' | 'bell check';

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
  commandText: CompilerCommandText;
}): BellResult<CompilerRoute> =>
{
  if (isNativeCompilerHost(params))
  {
    return { success: true, value: { kind: 'native' } };
  }

  if ((params.platform === 'darwin' || params.platform === 'linux') && params.user !== null)
  {
    return { success: true, value: { kind: 'container', user: params.user } };
  }

  return {
    success: false,
    error: {
      code: 'host-unsupported',
      message:
        `${params.commandText} cannot run the Rattle compiler on this machine, which is ${params.platform}/${params.arch}.`,
      fix: `Run \`${params.commandText}\` on macOS, on Linux, or on an x86-64 Linux machine with AVX2.`,
    },
  };
};

// The machine that runs the compiler of a tested toolchain and what it builds.
const testedToolchainHosts = {
  'aarch64-darwin': { platform: 'darwin', arch: 'arm64', text: 'an Apple silicon Mac, with a Node.js for arm64' },
} as const satisfies Record<TestedToolchainTarget, { platform: string; arch: string; text: string; }>;

// Null when this machine builds for the target natively, the only way bell builds for it.
export const findTestedToolchainHostFault = (params: {
  platform: string;
  arch: string;
  target: TestedToolchainTarget;
}): BellError | null =>
{
  const host = testedToolchainHosts[params.target];

  if (params.platform === host.platform && params.arch === host.arch)
  {
    return null;
  }

  return {
    code: 'host-unsupported',
    message:
      `\`bell build --target ${params.target}\` runs only on ${host.text}, and this machine is ${params.platform}/${params.arch}.`,
    fix: `Run it on ${host.text}, or run \`bell build\` without --target, which builds for x86-64 Linux.`,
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
