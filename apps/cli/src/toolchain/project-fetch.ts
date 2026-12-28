import type { CompilerPin } from '@rattlebell/contract/compilers';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { LockedCompilerToolchain, LockfileFormat2 } from '@rattlebell/contract/lockfile';

import type { CommandContext } from '../command.ts';
import type { StoreInstallResult } from './project-toolchain.ts';

import { buildChildProcessEnv } from '@rattlebell/child-process/child-process';
import { PROVING_COMPILER_TARGET } from '@rattlebell/contract/compilers';
import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';

import { findLockedMacToolchain, findLockedToolchain } from '../resolve/toolchain-lock.ts';
import { compilerImage } from './compiler-image.ts';
import { pullDockerImage } from './docker/client.ts';
import { loadDockerImageState } from './docker/start.ts';
import { findMacHostFault } from './host.ts';
import { loadCompilerRoute } from './project-run.ts';
import { installIntoStore } from './project-toolchain.ts';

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

  return macToolchain === null
    ? { success: true, value: null }
    : installIntoStore({ context: params.context, toolchain: macToolchain, isProofKitWanted: false });
};

const pullCompilerImage = (params: FetchParams): Promise<BellError | null> =>
{
  params.context.report({
    kind: 'activity',
    label: 'Pulling the Docker image the Rattle compiler runs in',
    progress: null,
  });

  return pullDockerImage({
    image: compilerImage.reference,
    commandText: COMMAND_TEXT,
    platform: params.context.host.platform,
    folderPath: params.projectFolderPath,
    env: buildChildProcessEnv(params.context.env),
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

// Brings what a later run of the compiler on this machine needs. The faults of the machine and the image come before the
// gigabytes of the release, and what the machine holds already costs no request.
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

  const toolchain = await installIntoStore({
    context: params.context,
    toolchain: locked,
    isProofKitWanted: locked.proofKitIntegrity !== null,
  });

  return toolchain.success
    ? {
      success: true,
      value: { toolchain: toolchain.value, macToolchain: macToolchain.value, image: image.value },
    }
    : toolchain;
};
