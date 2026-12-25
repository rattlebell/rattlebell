import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { Manifest } from '@rattlebell/contract/manifest';
import type { TestedToolchainTarget, ToolchainIdentity, ToolchainTarget } from '@rattlebell/contract/toolchains';

// The one target Rattle itself builds for, so the target of every verified toolchain bell installs.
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

type CompilerCommand = {
  // Relative to the folder of the project.
  outputFolderPath: string;
  // The checkout RATTLE_HOME names for the command, completing "set RATTLE_HOME to".
  checkoutAdvice: string;
};

const RECORDED_CHECKOUT_ADVICE =
  'the folder rattle of a checkout of the Rattle repository in which Rattle was built and its results recorded with `bazel build --define checked=record`';

// The commands that run the Rattle compiler on this machine.
export const compilerCommands = {
  'bell build': {
    outputFolderPath: '.rattlebell/build',
    checkoutAdvice: 'the folder rattle of a checkout of the Rattle repository in which the compiler was built',
  },
  'bell check': { outputFolderPath: '.rattlebell/check', checkoutAdvice: RECORDED_CHECKOUT_ADVICE },
  'bell prove': { outputFolderPath: '.rattlebell/prove', checkoutAdvice: RECORDED_CHECKOUT_ADVICE },
} as const satisfies Record<string, CompilerCommand>;

export type CompilerCommandText = keyof typeof compilerCommands;

// The commands that run a verified build of Rattle through Bazel.
export type VerifiedBuildCommandText = Exclude<CompilerCommandText, 'bell build'>;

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
