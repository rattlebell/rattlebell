import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { ProofPackage } from '@rattlebell/proof-system/proof-project';
import type { ProofProject } from '@rattlebell/proof-system/proof-system';

import { collectEachResult } from '@rattlebell/contract/errors';
import { buildProofProject } from '@rattlebell/proof-system/proof-project';

import type { CommandContext } from '../command.ts';
import type { LockedRegistryVersion } from '../lib/locked-packages.ts';
import type { CompilerCommandText } from './host.ts';

import { loadFolderPrograms } from '../lib/crate-manifests.ts';
import { downloadMissingTarballs } from '../lib/package-downloads.ts';
import { loadStoredPackage } from '../lib/stored-package.ts';
import { formatProjectFault } from '../resolve/proof-project.ts';

export type StoredProjectParams = {
  context: Pick<CommandContext, 'registry' | 'store' | 'report'>;
  // Every package of the registry in the project, each once.
  versions: LockedRegistryVersion[];
  // The crates from other folders than those of the package store, such as a copy of the project.
  ownPackages: ProofPackage[];
  // One of the versions or of the own packages.
  root: { name: PackageName; folderPath: string; };
  commandText: CompilerCommandText;
  // The subject of the sentence that names a mismatch, such as `The source of json 1.0.0`.
  sourceText: string;
  // How a person goes on where a source does not fit what the registry says of it, since nobody but its owner can mend
  // it.
  mismatchFix: string;
};

const buildSourceMismatchError = (params: StoredProjectParams, fault: string): BellError =>
{
  return {
    code: 'manifest-mismatch',
    message: `${params.sourceText} does not fit what the registry says of it: ${fault}.`,
    fix: params.mismatchFix,
  };
};

const loadDownloadedPackage = async (
  params: StoredProjectParams,
  version: LockedRegistryVersion,
): Promise<BellResult<ProofPackage>> =>
{
  const { store } = params.context;
  const stored = await loadStoredPackage(store, version);

  switch (stored.kind)
  {
    case 'loaded':
      return { success: true, value: stored.proofPackage };
    case 'unreadable':
      // The archive was whole when it came, so a new download mends the folder.
      return {
        success: false,
        error: {
          ...stored.error,
          fix: `Delete ${
            store.getPackageFolderPath(version)
          }, then run \`${params.commandText}\` again, which downloads the package anew.`,
        },
      };
    case 'mismatched':
      return { success: false, error: buildSourceMismatchError(params, stored.fault) };
  }
};

// The own packages beside the crate of each version, in its folder of the package store, once the archives the store
// lacks are there. Every archive is verified before anything reads it.
export const loadStoredProject = async (params: StoredProjectParams): Promise<BellResult<ProofProject>> =>
{
  const downloaded = await downloadMissingTarballs({ context: params.context, versions: params.versions });

  if (!downloaded.success)
  {
    return downloaded;
  }

  // The root last, so a fault of a package below it comes first.
  const orderedVersions = [
    ...params.versions.filter((version) => version.name !== params.root.name),
    ...params.versions.filter((version) => version.name === params.root.name),
  ];
  const storedPackages = await collectEachResult(orderedVersions, (version) => loadDownloadedPackage(params, version));

  if (!storedPackages.success)
  {
    return storedPackages;
  }

  const programs = await loadFolderPrograms(params.root.folderPath);

  if (!programs.success)
  {
    return programs;
  }

  const built = buildProofProject({
    rootName: params.root.name,
    packages: [...storedPackages.value, ...params.ownPackages],
    programs: programs.value,
  });

  return built.kind === 'built'
    ? { success: true, value: built.project }
    : { success: false, error: buildSourceMismatchError(params, formatProjectFault(built, 'the registry')) };
};
