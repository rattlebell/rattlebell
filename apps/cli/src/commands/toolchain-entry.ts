import type { CompilerPin } from '@rattlebell/contract/compilers';
import type { BellResult } from '@rattlebell/contract/errors';
import type { ListedToolchain } from '@rattlebell/contract/listed-toolchains';
import type { LockedCompilerToolchain, LockfileFormat2 } from '@rattlebell/contract/lockfile';

import type { CommandContext } from '../command.ts';

import {
  findLockedToolchain,
  findNewestToolchainPin,
  formatToolchainChoiceFix,
  lockListedToolchain,
} from '../resolve/toolchain-lock.ts';
import { HOST_COMPILER_TARGET } from '../toolchain/host.ts';

export type LoadToolchains = () => Promise<BellResult<ListedToolchain[]>>;

// One loader per run of a command, which reads the list of the registry at the first call alone.
export const buildRunToolchainLoader = (context: CommandContext): LoadToolchains =>
{
  let loaded: Promise<BellResult<ListedToolchain[]>> | null = null;

  const loadToolchains: LoadToolchains = async () =>
  {
    context.report({ kind: 'activity', label: 'Reading the toolchains of the registry', progress: null });

    const list = await context.registry.toolchains.getToolchainList({});

    return list.success ? { success: true, value: list.value.toolchains } : list;
  };

  return () =>
  {
    loaded ??= loadToolchains();

    return loaded;
  };
};

// The toolchain entry a lockfile takes for the pin: the locked one while the pin picks it, else the one the registry
// lists, which is read only then. null for a project without a pin. It downloads no archive.
export const loadToolchainEntry = async (params: {
  pin: CompilerPin | null;
  lockfile: LockfileFormat2 | null;
  loadToolchains: LoadToolchains;
}): Promise<BellResult<LockedCompilerToolchain | null>> =>
{
  if (params.pin === null)
  {
    return { success: true, value: null };
  }

  const wanted = { pin: params.pin, target: HOST_COMPILER_TARGET };
  const locked = findLockedToolchain(params.lockfile?.toolchain ?? null, wanted);

  if (locked !== null)
  {
    return { success: true, value: locked };
  }

  const toolchains = await params.loadToolchains();

  return toolchains.success ? lockListedToolchain(toolchains.value, wanted) : toolchains;
};

// The pin a project takes in place of a commit alone, which names no release.
export const loadNewestPin = async (loadToolchains: LoadToolchains): Promise<BellResult<CompilerPin>> =>
{
  const toolchains = await loadToolchains();

  if (!toolchains.success)
  {
    return toolchains;
  }

  const pin = findNewestToolchainPin(toolchains.value, HOST_COMPILER_TARGET);

  if (pin === null)
  {
    return {
      success: false,
      error: {
        code: 'toolchain-not-found',
        message: `The registry lists no toolchain that bell can install for ${HOST_COMPILER_TARGET}.`,
        fix: formatToolchainChoiceFix(toolchains.value, HOST_COMPILER_TARGET),
      },
    };
  }

  return { success: true, value: pin };
};
