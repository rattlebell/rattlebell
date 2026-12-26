import type { CompilerPin } from '@rattlebell/contract/compilers';
import type { BellResult } from '@rattlebell/contract/errors';
import type { ListedToolchain } from '@rattlebell/contract/listed-toolchains';
import type { LockedCompilerToolchain, LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { ProjectManifest } from '@rattlebell/contract/manifest';

import type { CommandContext } from '../command.ts';

import {
  findLockedToolchain,
  findNewestToolchainPin,
  formatToolchainChoiceFix,
  lockListedToolchain,
  NO_TOOLCHAIN_LISTED_TEXT,
} from '../resolve/toolchain-lock.ts';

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
// lists, which is read only then. It downloads no archive.
export const loadToolchainEntry = async (params: {
  pin: CompilerPin;
  // Of the project, for whichever pin.
  locked: LockedCompilerToolchain | null;
  loadToolchains: LoadToolchains;
}): Promise<BellResult<LockedCompilerToolchain>> =>
{
  const locked = findLockedToolchain(params.locked, params.pin);

  if (locked !== null)
  {
    return { success: true, value: locked };
  }

  const toolchains = await params.loadToolchains();

  return toolchains.success ? lockListedToolchain(toolchains.value, params.pin) : toolchains;
};

// The toolchain entry of the project as its files stand; null for one that pins no compiler.
export const loadProjectToolchainEntry = async (params: {
  manifest: ProjectManifest;
  lockfile: LockfileFormat2 | null;
  loadToolchains: LoadToolchains;
}): Promise<BellResult<LockedCompilerToolchain | null>> =>
{
  if (params.manifest.rattle === null)
  {
    return { success: true, value: null };
  }

  return loadToolchainEntry({
    pin: params.manifest.rattle,
    locked: params.lockfile?.toolchain ?? null,
    loadToolchains: params.loadToolchains,
  });
};

// The pin of a project that names no release.
export const loadNewestPin = async (loadToolchains: LoadToolchains): Promise<BellResult<CompilerPin>> =>
{
  const toolchains = await loadToolchains();

  if (!toolchains.success)
  {
    return toolchains;
  }

  const pin = findNewestToolchainPin(toolchains.value);

  if (pin === null)
  {
    return {
      success: false,
      error: {
        code: 'toolchain-not-found',
        message: NO_TOOLCHAIN_LISTED_TEXT,
        fix: formatToolchainChoiceFix(toolchains.value),
      },
    };
  }

  return { success: true, value: pin };
};
