import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { Manifest } from '@rattlebell/contract/manifest';
import type { ToolchainIdentity, ToolchainTarget } from '@rattlebell/contract/toolchains';

// The one target Rattle builds for, so the target of every toolchain bell installs.
export const HOST_TOOLCHAIN_TARGET: ToolchainTarget = 'x86_64-linux';

// What the answers of the platform count for in the project; null when it pins no Rattle.
export const getProjectToolchain = (root: Pick<Manifest, 'rattle'>): ToolchainIdentity | null =>
{
  return root.rattle === null ? null : { rattle: root.rattle, target: HOST_TOOLCHAIN_TARGET };
};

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
