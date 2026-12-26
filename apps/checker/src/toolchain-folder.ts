import type { RegistryObjectLoad } from './platform-check-storage.ts';
import type { ProvingToolchain, ProvingToolchainArchive } from './proving-toolchain.ts';

import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';

import { compilerArchiveRules } from '@rattlebell/archive/compiler-archive-rules';
import { unpackArchive } from '@rattlebell/archive/unpack';
import { integrityToHexDigest } from '@rattlebell/contract/versions';

import { formatErrorCause } from './error-cause.ts';

// Where the image holds the toolchains it was built with, and where a check puts one it lacks.
export const TOOLCHAINS_FOLDER_PATH = '/opt/rattlebell/toolchains';

type ToolchainFolderReady = {
  kind: 'ready';
  // Both archives of the toolchain, unpacked into this one folder.
  folderPath: string;
};

type ToolchainFolderFailed = {
  kind: 'failed';
  reason: string;
};

export type ToolchainFolder = ToolchainFolderReady | ToolchainFolderFailed;

type LoadToolchainArchive = (archive: ProvingToolchainArchive) => Promise<RegistryObjectLoad>;

const isFolder = async (path: string): Promise<boolean> =>
{
  try
  {
    return (await stat(path)).isDirectory();
  }
  catch
  {
    return false;
  }
};

const installArchive = async (params: {
  archive: ProvingToolchainArchive;
  loadArchive: LoadToolchainArchive;
  partialFolderPath: string;
  releaseFolderPath: string;
}): Promise<string | null> =>
{
  const loaded = await params.loadArchive(params.archive);

  if (loaded.kind === 'failed')
  {
    return `the ${params.archive.kind} archive of the toolchain could not be loaded: ${loaded.reason}`;
  }

  const archiveFilePath = join(params.partialFolderPath, `${params.archive.kind}.tar.zst`);
  const unpacked = await unpackArchive({
    stream: loaded.body,
    archiveFilePath: archiveFilePath,
    expectedIntegrity: params.archive.integrity,
    expectedSizeBytes: params.archive.sizeBytes,
    rules: compilerArchiveRules[params.archive.kind],
    targetFolderPath: params.releaseFolderPath,
    validateUnpackedSize: () => Promise.resolve(null),
  });

  await rm(archiveFilePath, { force: true });

  return unpacked.success
    ? null
    : `the ${params.archive.kind} archive of the toolchain could not be unpacked: ${unpacked.error.message}`;
};

const installToolchain = async (params: {
  toolchain: ProvingToolchain;
  loadArchive: LoadToolchainArchive;
  folderPath: string;
}): Promise<ToolchainFolder> =>
{
  const partialFolderPath = `${params.folderPath}.partial`;
  const releaseFolderPath = join(partialFolderPath, 'release');

  try
  {
    await mkdir(releaseFolderPath, { recursive: true });

    // No path stands in both archives, so each unpacks beside the other.
    const faults = await Promise.all(
      Object.values(params.toolchain.archives).map((archive) =>
      {
        return installArchive({
          archive: archive,
          loadArchive: params.loadArchive,
          partialFolderPath: partialFolderPath,
          releaseFolderPath: releaseFolderPath,
        });
      }),
    );
    const fault = faults.find((entry) => entry !== null);

    if (fault !== undefined)
    {
      return { kind: 'failed', reason: fault };
    }

    await rename(releaseFolderPath, params.folderPath);

    return { kind: 'ready', folderPath: params.folderPath };
  }
  catch (e)
  {
    return { kind: 'failed', reason: `the toolchain could not be put in place: ${formatErrorCause(e)}` };
  }
  finally
  {
    await rm(partialFolderPath, { recursive: true, force: true });
  }
};

// Named by the hashes of both archives, so a folder that stands holds what the registry lists now, whoever filled it.
const buildToolchainFolderName = (toolchain: ProvingToolchain): string =>
{
  const buildDigest = integrityToHexDigest(toolchain.integrities.buildIntegrity);
  const proofKitDigest = integrityToHexDigest(toolchain.integrities.proofKitIntegrity);

  return `${buildDigest}-${proofKitDigest}`;
};

// The folder of the toolchain, filled from both of its archives where it does not stand yet. This process owns every
// file of it, and another user reads it alone.
export const prepareToolchainFolder = async (params: {
  toolchain: ProvingToolchain;
  toolchainsFolderPath: string;
  loadArchive: LoadToolchainArchive;
}): Promise<ToolchainFolder> =>
{
  const folderPath = join(params.toolchainsFolderPath, buildToolchainFolderName(params.toolchain));

  if (await isFolder(folderPath))
  {
    return { kind: 'ready', folderPath: folderPath };
  }

  return installToolchain({ toolchain: params.toolchain, loadArchive: params.loadArchive, folderPath: folderPath });
};
