import type { CompilerTarget } from '@rattlebell/contract/compilers';
import type { BellResult } from '@rattlebell/contract/errors';
import type { LockedCompilerToolchain } from '@rattlebell/contract/lockfile';

import type { CommandContext } from '../command.ts';
import type { LockedArchives } from '../lib/compiler-store.ts';
import type { ProjectFilesPlan } from '../lib/project-files.ts';
import type { LoadToolchains } from '../resolve/toolchain-lock.ts';
import type { CompilerCommandText } from './host.ts';
import type { FetchedImage } from './project-image.ts';
import type { StoreInstallResult } from './project-toolchain.ts';

import { PROVING_COMPILER_TARGET } from '@rattlebell/contract/compilers';

import { toLockedBuild } from '../lib/compiler-store.ts';
import { findLockedMacToolchain } from '../resolve/toolchain-lock.ts';
import { findMacHostFault } from './host.ts';
import { prepareCompilerImage } from './project-image.ts';
import { findPinnedToolchain, loadCompilerRoute } from './project-run.ts';
import { findLockedRelease, installIntoStore } from './project-toolchain.ts';

export type ProjectToolchainFetch = {
  // Each toolchain is null when the fetch leaves it out.
  toolchain: StoreInstallResult | null;
  macToolchain: StoreInstallResult | null;
  // Only a fetch of the Linux compiler can need a Docker image.
  image: FetchedImage | null;
};

type FetchToolchains = {
  commandText: CompilerCommandText;
  linux: { key: LockedArchives; locked: LockedCompilerToolchain; } | null;
  mac: LockedCompilerToolchain | null;
};

type FetchParams = {
  context: CommandContext;
  loadToolchains: LoadToolchains;
  projectFolderPath: string;
  // A package-only fetch also skips the list of the registry, even for an unpinned project.
  toolchains: FetchToolchains | null;
};

// A fetch and a check of the store must agree on exactly which archives to look for.
export const getFetchToolchains = (params: {
  context: CommandContext;
  plan: ProjectFilesPlan;
  projectFolderPath: string;
  target: CompilerTarget | null;
  isBuildOnly: boolean;
}): BellResult<FetchToolchains> =>
{
  const { manifest, lockfile } = params.plan;
  const { target } = params;
  const option: '' | ` --target ${CompilerTarget}` = target === null ? '' : ` --target ${target}`;
  const commandText: CompilerCommandText = `bell fetch${option}${params.isBuildOnly ? ' --build-only' : ''}`;

  if (target === null && manifest.rattle === null)
  {
    return { success: true, value: { commandText: commandText, linux: null, mac: null } };
  }

  const pinned = findPinnedToolchain(
    { project: { folderPath: params.projectFolderPath, manifest: manifest }, lockfile: lockfile },
    { commandText: commandText, target: target ?? PROVING_COMPILER_TARGET, firstCompilerVersion: null },
  );

  if (!pinned.success)
  {
    return pinned;
  }

  if (target === 'aarch64-darwin')
  {
    return { success: true, value: { commandText: commandText, linux: null, mac: pinned.value } };
  }

  const locked = pinned.value;
  const mac = target === null && findMacHostFault(params.context.host, commandText) === null
    ? findLockedMacToolchain(lockfile, locked.compiler)
    : null;
  const release = findLockedRelease(locked);
  const key = params.isBuildOnly || release === null ? toLockedBuild(locked) : release;

  return { success: true, value: { commandText: commandText, linux: { key: key, locked: locked }, mac: mac } };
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

// On a Mac, fetch the native build first so even a machine without Docker gets it. Check the image before
// downloading any of the Linux archives.
export const fetchProjectToolchain = async (params: FetchParams): Promise<BellResult<ProjectToolchainFetch>> =>
{
  if (params.toolchains === null)
  {
    return { success: true, value: { toolchain: null, macToolchain: null, image: null } };
  }

  // Store the list even when the machine already holds every archive.
  const list = await params.loadToolchains();

  if (!list.success)
  {
    return list;
  }

  const { linux, mac, commandText } = params.toolchains;
  const macToolchain = await fetchMacToolchain(params, mac);

  if (!macToolchain.success)
  {
    return macToolchain;
  }

  if (linux === null)
  {
    return { success: true, value: { toolchain: null, macToolchain: macToolchain.value, image: null } };
  }

  const { key, locked } = linux;
  const route = await loadCompilerRoute(
    { context: params.context, commandText: commandText, target: PROVING_COMPILER_TARGET },
    params.projectFolderPath,
  );

  if (!route.success)
  {
    return route;
  }

  const image = await prepareCompilerImage({
    context: params.context,
    commandText: commandText,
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
