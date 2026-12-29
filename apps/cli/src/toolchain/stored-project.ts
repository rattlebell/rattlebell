import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { ProofPackage, ProofProjectResult } from '@rattlebell/proof-system/proof-project';
import type { ProofProject } from '@rattlebell/proof-system/proof-system';

import { collectEachResult } from '@rattlebell/contract/errors';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { formatPackageDisplayName, formatPackageVersionDisplayName } from '@rattlebell/contract/names';
import { buildProofProject } from '@rattlebell/proof-system/proof-project';

import type { CommandContext } from '../command.ts';
import type { LockedRegistryVersion } from '../lib/locked-packages.ts';
import type { CompilerCommandText } from './host.ts';

import { loadFolderPrograms } from '../lib/crate-manifests.ts';
import { downloadMissingTarballs } from '../lib/package-downloads.ts';
import { loadInstalledManifest } from '../lib/project.ts';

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

const formatProjectFault = (fault: Exclude<ProofProjectResult, { kind: 'built'; }>): string =>
{
  switch (fault.kind)
  {
    case 'package-missing':
      return `${formatPackageDisplayName(fault.dependentName)} depends on ${
        formatPackageDisplayName(fault.name)
      }, which the registry does not list`;
    case 'cycle':
      return `packages depend on each other in a cycle, ${fault.names.map(formatPackageDisplayName).join(' → ')}`;
    case 'package-unreached':
      return `no package depends on ${formatPackageDisplayName(fault.name)}, which the registry lists`;
  }
};

const loadStoredPackage = async (
  params: StoredProjectParams,
  version: LockedRegistryVersion,
): Promise<BellResult<ProofPackage>> =>
{
  const folderPath = params.context.store.getPackageFolderPath(version);
  const manifest = await loadInstalledManifest(folderPath);

  if (!manifest.success)
  {
    // The archive was whole when it came, so a new download mends the folder.
    return {
      success: false,
      error: {
        ...manifest.error,
        fix: `Delete ${folderPath}, then run \`${params.commandText}\` again, which downloads the package anew.`,
      },
    };
  }

  const { name: foundName, version: foundVersion } = manifest.value;

  if (foundName !== version.name || foundVersion !== version.version)
  {
    const fault = `${MANIFEST_FILE_NAME} of ${formatPackageVersionDisplayName(version.name, version.version)} names ${
      formatPackageVersionDisplayName(foundName, foundVersion)
    }`;

    return { success: false, error: buildSourceMismatchError(params, fault) };
  }

  return { success: true, value: { manifest: manifest.value, folderPath: folderPath } };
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
  const storedPackages = await collectEachResult(orderedVersions, (version) => loadStoredPackage(params, version));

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
    : { success: false, error: buildSourceMismatchError(params, formatProjectFault(built)) };
};
