import type { CompilerIdentity, CompilerPin } from '@rattlebell/contract/compilers';
import type { BellResult } from '@rattlebell/contract/errors';
import type { ListedToolchain } from '@rattlebell/contract/listed-toolchains';
import type { LockedCompilerToolchain, LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { ProjectManifest } from '@rattlebell/contract/manifest';

import type { CommandContext } from '../command.ts';

import {
  buildMacToolchainNotListedError,
  findListedMacToolchain,
  findLockedMacToolchain,
  findLockedToolchain,
  findNewestMacToolchainPin,
  findNewestProvingToolchainPin,
  findNewestToolchainPin,
  formatToolchainChoiceFix,
  lockListedToolchain,
  NO_TOOLCHAIN_LISTED_TEXT,
  toLockedToolchain,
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

// The fix of a command with --target where the registry lists no toolchain for a Mac.
const formatMacToolchainFix = (toolchains: ListedToolchain[]): string =>
{
  const dockerFix = 'Leave out --target to build for x86-64 Linux, which a Mac does in Docker.';
  const newestPin = findNewestMacToolchainPin(toolchains);

  return newestPin === null
    ? dockerFix
    : `${dockerFix} The newest release with one is ${newestPin}: \`bell toolchain install --target aarch64-darwin ${newestPin}\` pins it.`;
};

type MacToolchainEntryParams = {
  // The one the project pins.
  compiler: CompilerIdentity;
  lockfile: LockfileFormat2 | null;
  loadToolchains: LoadToolchains;
};

// The entry a lockfile takes for a Mac beside the one of the pin: the locked one while it is of the same compiler, else
// the one the registry lists.
export const loadMacToolchainEntry = async (
  params: MacToolchainEntryParams,
): Promise<BellResult<LockedCompilerToolchain>> =>
{
  const locked = findLockedMacToolchain(params.lockfile, params.compiler);

  if (locked !== null)
  {
    return { success: true, value: locked };
  }

  const toolchains = await params.loadToolchains();

  if (!toolchains.success)
  {
    return toolchains;
  }

  const listed = findListedMacToolchain(toolchains.value, params.compiler);

  return listed === null
    ? {
      success: false,
      error: buildMacToolchainNotListedError(params.compiler, formatMacToolchainFix(toolchains.value)),
    }
    : { success: true, value: toLockedToolchain(listed) };
};

// The same for a command that does not ask for a Mac: a project that locks a toolchain for one keeps one, also after a
// change of its pin, unless the registry lists none for the new release. null for every other project. The command that
// saves the lockfile says what it lost, with formatLostMacToolchain.
export const loadKeptMacToolchainEntry = async (
  params: MacToolchainEntryParams,
): Promise<BellResult<LockedCompilerToolchain | null>> =>
{
  if (params.lockfile?.macToolchain === undefined)
  {
    return { success: true, value: null };
  }

  const entry = await loadMacToolchainEntry(params);

  return !entry.success && entry.error.code === 'toolchain-not-found' ? { success: true, value: null } : entry;
};

// The pin of a project that names no release: the newest one the registry lists.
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

export type NewProjectPin = {
  pin: CompilerPin;
  // Whether the registry lists the release with a proof kit, so that bell check can prove with it.
  hasProofKit: boolean;
};

// The pin of a project bell creates: the newest release that proves, and while none does, the newest one.
export const loadNewProjectPin = async (loadToolchains: LoadToolchains): Promise<BellResult<NewProjectPin>> =>
{
  const toolchains = await loadToolchains();

  if (!toolchains.success)
  {
    return toolchains;
  }

  const provingPin = findNewestProvingToolchainPin(toolchains.value);

  if (provingPin !== null)
  {
    return { success: true, value: { pin: provingPin, hasProofKit: true } };
  }

  const newestPin = await loadNewestPin(loadToolchains);

  return newestPin.success ? { success: true, value: { pin: newestPin.value, hasProofKit: false } } : newestPin;
};

// As loadNewestPin, for a project that asks for the toolchain of a Mac.
export const loadNewestMacPin = async (loadToolchains: LoadToolchains): Promise<BellResult<CompilerPin>> =>
{
  const toolchains = await loadToolchains();

  if (!toolchains.success)
  {
    return toolchains;
  }

  const pin = findNewestMacToolchainPin(toolchains.value);

  return pin === null
    ? { success: false, error: buildMacToolchainNotListedError(null, formatMacToolchainFix(toolchains.value)) }
    : { success: true, value: pin };
};
