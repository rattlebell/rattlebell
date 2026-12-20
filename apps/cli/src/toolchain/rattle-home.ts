import type { LockedToolchain, Lockfile } from '@rattlebell/contract/lockfile';
import type { Manifest } from '@rattlebell/contract/manifest';
import type { RattleRevision, ToolchainTarget } from '@rattlebell/contract/toolchains';

import type { ToolchainStore } from '../lib/toolchain-store.ts';

// The one target Rattle builds for, so the target of every toolchain bell installs.
export const HOST_TOOLCHAIN_TARGET: ToolchainTarget = 'x86_64-linux';

type InstalledToolchainHomeInStore = {
  kind: 'store';
  rattleHome: string;
};

type InstalledToolchainHomeNotPinned = {
  kind: 'not-pinned';
};

type InstalledToolchainHomeNotInstalled = {
  kind: 'not-installed';
  rattle: RattleRevision;
};

export type InstalledToolchainHome =
  | InstalledToolchainHomeInStore
  | InstalledToolchainHomeNotPinned
  | InstalledToolchainHomeNotInstalled;

type LockedToolchainMatchNotLocked = {
  kind: 'not-locked';
};

type LockedToolchainMatchPinDiffers = {
  kind: 'pin-differs';
  pin: RattleRevision;
  locked: LockedToolchain;
};

type LockedToolchainMatchLocked = {
  kind: 'locked';
  toolchain: LockedToolchain;
};

export type LockedToolchainMatch =
  | LockedToolchainMatchNotLocked
  | LockedToolchainMatchPinDiffers
  | LockedToolchainMatchLocked;

// A null pin takes the locked entry as it is.
export const matchLockedToolchain = (
  pin: RattleRevision | null,
  locked: LockedToolchain | undefined,
): LockedToolchainMatch =>
{
  if (locked === undefined)
  {
    return { kind: 'not-locked' };
  }

  if (pin !== null && locked.rattle !== pin)
  {
    return { kind: 'pin-differs', pin: pin, locked: locked };
  }

  return { kind: 'locked', toolchain: locked };
};

// The folder of the store that holds the toolchain the lockfile pins for the project, a RATTLE_HOME.
export const findInstalledToolchainHome = async (params: {
  manifest: Manifest;
  lockfile: Lockfile;
  toolchains: ToolchainStore;
}): Promise<InstalledToolchainHome> =>
{
  if (params.manifest.rattle === null)
  {
    return { kind: 'not-pinned' };
  }

  const match = matchLockedToolchain(params.manifest.rattle, params.lockfile.toolchain);

  if (match.kind !== 'locked')
  {
    return { kind: 'not-installed', rattle: params.manifest.rattle };
  }

  if (!(await params.toolchains.has(match.toolchain)))
  {
    return { kind: 'not-installed', rattle: params.manifest.rattle };
  }

  return { kind: 'store', rattleHome: params.toolchains.getFolderPath(match.toolchain) };
};
