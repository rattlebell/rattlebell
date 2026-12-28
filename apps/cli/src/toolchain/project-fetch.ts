import type { CompilerPin } from '@rattlebell/contract/compilers';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { LockedCompilerToolchain, LockfileFormat2 } from '@rattlebell/contract/lockfile';

import type { CommandContext } from '../command.ts';
import type { StoreInstallResult } from './project-toolchain.ts';

import { PROVING_COMPILER_TARGET } from '@rattlebell/contract/compilers';
import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';

import { toLockedBuild } from '../lib/compiler-store.ts';
import { findLockedMacToolchain, findLockedToolchain } from '../resolve/toolchain-lock.ts';
import { compilerImage } from './compiler-image.ts';
import { pullDockerImage } from './docker/client.ts';
import { COMPILER_IMAGE_TEXT } from './docker/faults.ts';
import { loadDockerImageState, toDockerCall } from './docker/start.ts';
import { findMacHostFault } from './host.ts';
import { loadCompilerRoute } from './project-run.ts';
import { findLockedRelease, installIntoStore } from './project-toolchain.ts';

const COMMAND_TEXT = 'bell fetch';

type FetchedImage = {
  // With its digest, as Docker takes it.
  reference: string;
  // false when the machine held it already.
  isPulled: boolean;
};

export type ProjectToolchainFetch = {
  toolchain: StoreInstallResult;
  // null on a machine that is no Mac with Apple silicon, and where the lockfile locks none.
  macToolchain: StoreInstallResult | null;
  // null on a machine that runs the compiler without Docker.
  image: FetchedImage | null;
};

type FetchParams = {
  context: CommandContext;
  projectFolderPath: string;
};

const fetchMacToolchain = async (
  params: FetchParams & { lockfile: LockfileFormat2; toolchain: LockedCompilerToolchain; },
): Promise<BellResult<StoreInstallResult | null>> =>
{
  const macToolchain = findMacHostFault(params.context.host, COMMAND_TEXT) === null
    ? findLockedMacToolchain(params.lockfile, params.toolchain.compiler)
    : null;

  if (macToolchain === null)
  {
    return { success: true, value: null };
  }

  const installed = await installIntoStore(params.context, toLockedBuild(macToolchain));

  return installed.success
    ? { success: true, value: { toolchain: macToolchain, ...installed.value } }
    : installed;
};

const pullCompilerImage = (params: FetchParams): Promise<BellError | null> =>
{
  params.context.report({ kind: 'activity', label: `Pulling ${COMPILER_IMAGE_TEXT}`, progress: null });

  return pullDockerImage({
    ...toDockerCall({
      context: params.context,
      commandText: COMMAND_TEXT,
      folderPath: params.projectFolderPath,
    }),
    image: compilerImage.reference,
  });
};

const fetchCompilerImage = async (params: FetchParams): Promise<BellResult<FetchedImage>> =>
{
  const imageState = await loadDockerImageState({
    context: params.context,
    commandText: COMMAND_TEXT,
    folderPath: params.projectFolderPath,
    image: compilerImage.reference,
  });

  if (imageState.kind === 'unavailable')
  {
    return { success: false, error: imageState.error };
  }

  const isMissing = imageState.kind === 'missing';
  const pullError = isMissing ? await pullCompilerImage(params) : null;

  return pullError === null
    ? { success: true, value: { reference: compilerImage.reference, isPulled: isMissing } }
    : { success: false, error: pullError };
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
  const locked = findLockedToolchain(params.lockfile.toolchain ?? null, params.pin);

  if (locked === null)
  {
    throw new Error(`A frozen install passed a ${LOCKFILE_FILE_NAME} that does not lock the pin ${params.pin}.`);
  }

  const macToolchain = await fetchMacToolchain({ ...params, toolchain: locked });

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

  const image: BellResult<FetchedImage | null> = route.value.kind === 'native'
    ? { success: true, value: null }
    : await fetchCompilerImage(params);

  if (!image.success)
  {
    return image;
  }

  const installed = await installIntoStore(params.context, findLockedRelease(locked) ?? toLockedBuild(locked));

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
