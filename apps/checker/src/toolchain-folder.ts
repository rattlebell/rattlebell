import type { ListedCompilerArchive } from '@rattlebell/contract/listed-toolchains';

import type { RegistryObjectLoad } from './platform-check-storage.ts';
import type { ProvingToolchain } from './proving-toolchain.ts';

import { lstat, mkdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';

import { compilerArchiveNames, compilerArchiveRules } from '@rattlebell/archive/compiler-archive-rules';
import { unpackArchive } from '@rattlebell/archive/unpack';
import { attemptSystemCall } from '@rattlebell/contract/system-call';
import { integrityToHexDigest } from '@rattlebell/contract/versions';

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

type LoadToolchainArchive = (archive: ListedCompilerArchive) => Promise<RegistryObjectLoad>;

// null where nothing stands at the path.
const findPreparedFolder = async (folderPath: string): Promise<ToolchainFolder | null> =>
{
  const entry = await attemptSystemCall(() => lstat(folderPath));

  if (entry.success)
  {
    return entry.value.isDirectory()
      ? { kind: 'ready', folderPath: folderPath }
      : { kind: 'failed', reason: `${folderPath}, where the toolchain belongs, is no folder` };
  }

  return entry.error.code === 'ENOENT'
    ? null
    : { kind: 'failed', reason: `the folder of the toolchain could not be read: ${entry.error.code}` };
};

const installArchive = async (params: {
  archive: ListedCompilerArchive;
  loadArchive: LoadToolchainArchive;
  partialFolderPath: string;
  releaseFolderPath: string;
}): Promise<string | null> =>
{
  const archiveText = `the archive of the ${compilerArchiveNames[params.archive.kind]}`;
  const loaded = await params.loadArchive(params.archive);

  if (loaded.kind === 'failed')
  {
    return `${archiveText} could not be loaded: ${loaded.reason}`;
  }

  const unpacked = await unpackArchive({
    stream: loaded.body,
    archiveFilePath: join(params.partialFolderPath, `${params.archive.kind}.tar.zst`),
    expectedIntegrity: params.archive.integrity,
    expectedSizeBytes: params.archive.sizeBytes,
    rules: compilerArchiveRules[params.archive.kind],
    targetFolderPath: params.releaseFolderPath,
    validateUnpackedSize: () => Promise.resolve(null),
  });

  return unpacked.success ? null : `${archiveText} could not be unpacked: ${unpacked.error.message}`;
};

// Throws an error of the system.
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
      params.toolchain.archives.map((archive) =>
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
// file of it, and another user can only read it.
export const prepareToolchainFolder = async (params: {
  toolchain: ProvingToolchain;
  toolchainsFolderPath: string;
  loadArchive: LoadToolchainArchive;
}): Promise<ToolchainFolder> =>
{
  const folderPath = join(params.toolchainsFolderPath, buildToolchainFolderName(params.toolchain));
  const prepared = await findPreparedFolder(folderPath);

  if (prepared !== null)
  {
    return prepared;
  }

  const installed = await attemptSystemCall(() =>
    installToolchain({ toolchain: params.toolchain, loadArchive: params.loadArchive, folderPath: folderPath })
  );

  return installed.success
    ? installed.value
    : { kind: 'failed', reason: `the toolchain could not be put in place: ${installed.error.code}` };
};
