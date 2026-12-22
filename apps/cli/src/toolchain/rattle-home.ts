import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { LockedToolchain, Lockfile } from '@rattlebell/contract/lockfile';
import type { Manifest } from '@rattlebell/contract/manifest';
import type { RattleRevision, ToolchainTarget } from '@rattlebell/contract/toolchains';

import type { StoreFolders } from '../lib/unpacked-archive-store.ts';
import type { CompilerCommandText, CompilerRoute } from './host.ts';

import { resolve } from 'node:path';

import { findAvx2Fault } from './host.ts';

// The one target Rattle builds for, so the target of every toolchain bell installs.
export const HOST_TOOLCHAIN_TARGET: ToolchainTarget = 'x86_64-linux';

type RattleTreeFolderRattleHome = {
  kind: 'rattle-home';
  // Absolute.
  folderPath: string;
};

type RattleTreeFolderInStore = {
  kind: 'in-store';
  // Absolute.
  folderPath: string;
};

type RattleTreeFolderNotPinned = {
  kind: 'not-pinned';
};

type RattleTreeFolderNotLocked = {
  kind: 'not-locked';
  rattle: RattleRevision;
};

export type RattleTreeFolderNotInStore = {
  kind: 'not-in-store';
  rattle: RattleRevision;
  // The absolute folder of the store it looked in.
  folderPath: string;
};

export type RattleTreeFolderFound = RattleTreeFolderRattleHome | RattleTreeFolderInStore;

export type RattleTreeFolder =
  | RattleTreeFolderFound
  | RattleTreeFolderNotPinned
  | RattleTreeFolderNotLocked
  | RattleTreeFolderNotInStore;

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

// The folder of the Rattle tree a command runs: RATTLE_HOME when set and not empty, else the folder the store holds
// for the toolchain the lockfile locks for the pin of the project. Each folder is resolved against cwd, since a child
// and Bazel would resolve a relative one against a folder of their own.
export const findRattleTreeFolder = async (params: {
  env: Record<string, string>;
  cwd: string;
  manifest: Manifest;
  lockfile: Lockfile;
  folders: StoreFolders<LockedToolchain>;
}): Promise<RattleTreeFolder> =>
{
  const rattleHome = params.env['RATTLE_HOME'];

  if (rattleHome !== undefined && rattleHome !== '')
  {
    return { kind: 'rattle-home', folderPath: resolve(params.cwd, rattleHome) };
  }

  if (params.manifest.rattle === null)
  {
    return { kind: 'not-pinned' };
  }

  const match = matchLockedToolchain(params.manifest.rattle, params.lockfile.toolchain);

  if (match.kind !== 'locked')
  {
    return { kind: 'not-locked', rattle: params.manifest.rattle };
  }

  const folderPath = resolve(params.cwd, params.folders.getFolderPath(match.toolchain));

  if (!(await params.folders.has(match.toolchain)))
  {
    return { kind: 'not-in-store', rattle: params.manifest.rattle, folderPath: folderPath };
  }

  return { kind: 'in-store', folderPath: folderPath };
};

// The checkout RATTLE_HOME names for each command, completing "set RATTLE_HOME to".
export const rattleHomeCheckoutAdvice = {
  'bell build': 'the folder rattle of a checkout of the Rattle repository in which the compiler was built',
  'bell check':
    'the folder rattle of a checkout of the Rattle repository in which Rattle was built and its results recorded with `bazel build --define checked=record`',
} as const satisfies Record<CompilerCommandText, string>;

export const buildToolchainNotPinnedError = (commandText: CompilerCommandText): BellError =>
{
  return {
    code: 'toolchain-not-pinned',
    message: 'RATTLE_HOME is not set, and rattlebell.json pins no Rattle toolchain.',
    fix:
      `Run \`bell toolchain install\`, which installs the newest verified toolchain and pins it, or set RATTLE_HOME to ${
        rattleHomeCheckoutAdvice[commandText]
      }.`,
  };
};

export const buildToolchainNotInstalledError = (params: {
  rattle: RattleRevision;
  commandText: CompilerCommandText;
}): BellError =>
{
  return {
    code: 'toolchain-not-installed',
    message:
      `rattlebell.json pins the Rattle toolchain ${params.rattle}, which rattlebell.lock does not lock or the store does not hold under the locked integrity.`,
    fix: `Run \`bell toolchain install\`, then run \`${params.commandText}\` again.`,
  };
};

// The tree folder a command runs, or the error that says why it has none. The CPU counts only where a tree of the store
// runs natively, and comes first then: a container emulates its own, and a compiler of RATTLE_HOME runs unchecked.
export const validateRattleTreeFolder = async (params: {
  treeFolder: RattleTreeFolder;
  route: CompilerRoute;
  commandText: CompilerCommandText;
  // The text of /proc/cpuinfo; null when it cannot be read.
  loadCpuInfoText: () => Promise<string | null>;
  buildNotInStoreError: (treeFolder: RattleTreeFolderNotInStore) => BellError;
}): Promise<BellResult<RattleTreeFolderFound>> =>
{
  if (params.treeFolder.kind !== 'rattle-home' && params.route.kind === 'native')
  {
    const avx2Fault = findAvx2Fault(await params.loadCpuInfoText(), params.commandText);

    if (avx2Fault !== null)
    {
      return { success: false, error: avx2Fault };
    }
  }

  switch (params.treeFolder.kind)
  {
    case 'rattle-home':
    case 'in-store':
      return { success: true, value: params.treeFolder };
    case 'not-pinned':
      return { success: false, error: buildToolchainNotPinnedError(params.commandText) };
    case 'not-locked':
      return {
        success: false,
        error: buildToolchainNotInstalledError({ rattle: params.treeFolder.rattle, commandText: params.commandText }),
      };
    case 'not-in-store':
      return { success: false, error: params.buildNotInStoreError(params.treeFolder) };
  }
};
