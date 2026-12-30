import type { BellResult } from '@rattlebell/contract/errors';
import type { LockedCompilerToolchain } from '@rattlebell/contract/lockfile';
import type { ProofProject, UnpackedToolchain } from '@rattlebell/proof-system/proof-system';

import { formatPackageDisplayName } from '@rattlebell/contract/names';
import { dependencyRules } from '@rattlebell/proof-system/package/rules';

import type { CommandContext } from '../command.ts';
import type { LockedRegistryVersion } from '../lib/locked-packages.ts';
import type { PublishedPackageRequest, ResolvedPackage } from '../resolve/published-package.ts';
import type { StoredProjectParams } from './stored-project.ts';

import { toLockedBuild } from '../lib/compiler-store.ts';
import { loadCratePrograms } from '../lib/installed-packages.ts';
import { nameEachMissingDocument, TOOLCHAIN_LIST_TEXT } from '../lib/offline.ts';
import { findMissingTarballTexts } from '../lib/package-downloads.ts';
import { formatResolvedPackage, resolvePublishedPackage } from '../resolve/published-package.ts';
import { findMissingArchiveTexts } from './project-toolchain.ts';
import { loadStoredProject } from './stored-project.ts';

// Reads the documents of the registry alone. Offline, the error names every document that is not stored.
export const resolveReportedPackage = async (
  params: PublishedPackageRequest & { report: CommandContext['report']; },
): Promise<BellResult<ResolvedPackage>> =>
{
  params.report({
    kind: 'activity',
    label: `Resolving ${formatPackageDisplayName(params.name)}`,
    progress: null,
  });

  return nameEachMissingDocument(params.loadDocument, (loadDocument) =>
  {
    return resolvePublishedPackage({
      name: params.name,
      version: params.version,
      otherVersionFix: params.otherVersionFix,
      loadDocument: loadDocument,
      context: params.context,
    });
  });
};

const getRootVersion = (resolved: ResolvedPackage): LockedRegistryVersion =>
{
  return { name: resolved.name, version: resolved.version.version, integrity: resolved.version.integrity };
};

// The version and every one below it, whose sources a build takes.
export const listSourceVersions = (resolved: ResolvedPackage): LockedRegistryVersion[] =>
{
  return [getRootVersion(resolved), ...resolved.dependencies];
};

// What an error calls each piece of a run on the version this machine lacks, for a run that downloads none.
export const findMissingBuildTexts = async (params: {
  context: Pick<CommandContext, 'store' | 'compilers'>;
  resolved: ResolvedPackage;
  // null where the list of the toolchains, which says which one builds, is not stored either.
  toolchain: LockedCompilerToolchain | UnpackedToolchain | null;
}): Promise<string[]> =>
{
  const tarballTexts = await findMissingTarballTexts(params.context.store, listSourceVersions(params.resolved));
  if (params.toolchain !== null && 'folderPath' in params.toolchain)
  {
    return tarballTexts;
  }

  const toolchainTexts = params.toolchain === null
    ? [TOOLCHAIN_LIST_TEXT]
    : await findMissingArchiveTexts(params.context.compilers, toLockedBuild(params.toolchain));

  return [...tarballTexts, ...toolchainTexts];
};

// The crates of the version and of every package below it, each from the package store.
export const loadPublishedProject = async (
  params: Pick<StoredProjectParams, 'context' | 'commandText' | 'mismatchFix'> & { resolved: ResolvedPackage; },
): Promise<BellResult<ProofProject>> =>
{
  return loadStoredProject({
    context: params.context,
    versions: listSourceVersions(params.resolved),
    ownCrates: [],
    rootName: params.resolved.name,
    loadPrograms: (root) => loadCratePrograms(root, dependencyRules),
    commandText: params.commandText,
    sourceText: `The source of ${formatResolvedPackage(params.resolved)}`,
    mismatchFix: params.mismatchFix,
  });
};
