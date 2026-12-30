import type { CompilerPin } from '@rattlebell/contract/compilers';
import type { BellResult } from '@rattlebell/contract/errors';
import type { LockedCompilerToolchain, LockfileFormat2 } from '@rattlebell/contract/lockfile';

import type { CommandContext } from '../command.ts';
import type { LockedArchives } from '../lib/compiler-store.ts';
import type { LoadToolchains } from '../resolve/toolchain-lock.ts';
import type { FetchedImage } from './project-image.ts';
import type { StoreInstallResult } from './project-toolchain.ts';

import { PROVING_COMPILER_TARGET } from '@rattlebell/contract/compilers';
import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';

import { toLockedBuild } from '../lib/compiler-store.ts';
import { findLockedMacToolchain, findLockedToolchain } from '../resolve/toolchain-lock.ts';
import { findMacHostFault } from './host.ts';
import { prepareCompilerImage } from './project-image.ts';
import { loadCompilerRoute } from './project-run.ts';
import { findLockedRelease, installIntoStore } from './project-toolchain.ts';

const COMMAND_TEXT = 'bell fetch';

export type ProjectToolchainFetch = {
  toolchain: StoreInstallResult;
  // null on a machine that is no Mac with Apple silicon, and where the lockfile locks none.
  macToolchain: StoreInstallResult | null;
  // null on a machine that runs the compiler without Docker.
  image: FetchedImage | null;
};

type FetchParams = {
  context: CommandContext;
  loadToolchains: LoadToolchains;
  projectFolderPath: string;
  isBuildOnly: boolean;
};

// The same archives for a fetch and for a check of what the machine already holds.
export const getFetchToolchains = (params: {
  context: CommandContext;
  pin: CompilerPin;
  lockfile: LockfileFormat2;
  isBuildOnly: boolean;
}): { key: LockedArchives; mac: LockedCompilerToolchain | null; locked: LockedCompilerToolchain; } =>
{
  const locked = findLockedToolchain(params.lockfile.toolchain ?? null, params.pin);

  if (locked === null)
  {
    throw new Error(`A frozen install passed a ${LOCKFILE_FILE_NAME} that does not lock the pin ${params.pin}.`);
  }

  const mac = findMacHostFault(params.context.host, COMMAND_TEXT) === null
    ? findLockedMacToolchain(params.lockfile, locked.compiler)
    : null;

  const release = findLockedRelease(locked);

  return {
    key: params.isBuildOnly || release === null ? toLockedBuild(locked) : release,
    mac: mac,
    locked: locked,
  };
};

const fetchMacToolchain = async (
  params: FetchParams,
  macToolchain: LockedCompilerToolchain | null,
): Promise<BellResult<StoreInstallResult | null>> =>
{
  if (macToolchain === null)
  {
    return { success: true, value: null };
  }

  const installed = await installIntoStore(params.context, toLockedBuild(macToolchain), params.loadToolchains);

  return installed.success
    ? { success: true, value: { toolchain: macToolchain, ...installed.value } }
    : installed;
};

// Brings what a later run of the compiler on this machine needs; what the machine holds already costs no request. The
// toolchain for a Mac comes first, since it builds without Docker, so a Mac without Docker still gets it. A fault of the
// machine or the image then ends the command before the gigabytes of the release.
export const fetchProjectToolchain = async (
  params: FetchParams & {
    pin: CompilerPin;
    // Fits the pin, as a frozen install takes it.
    lockfile: LockfileFormat2;
  },
): Promise<BellResult<ProjectToolchainFetch>> =>
{
  const { key, mac, locked } = getFetchToolchains(params);
  const macToolchain = await fetchMacToolchain(params, mac);

  if (!macToolchain.success)
  {
    return macToolchain;
  }

  const route = await loadCompilerRoute(
    { context: params.context, commandText: COMMAND_TEXT, target: PROVING_COMPILER_TARGET },
    params.projectFolderPath,
  );

  if (!route.success)
  {
    return route;
  }

  const image = await prepareCompilerImage({
    context: params.context,
    commandText: COMMAND_TEXT,
    folderPath: params.projectFolderPath,
    route: route.value,
    key: key,
    purpose: 'fetch',
  });

  if (!image.success)
  {
    return image;
  }

  const installed = await installIntoStore(params.context, key, params.loadToolchains);

  return installed.success
    ? {
      success: true,
      value: {
        toolchain: { toolchain: locked, ...installed.value },
        macToolchain: macToolchain.value,
        image: image.value,
      },
    }
    : installed;
};
