import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { LockedCompilerToolchain } from '@rattlebell/contract/lockfile';
import type { ProofPackage } from '@rattlebell/proof-system/proof-project';
import type { ProofProject } from '@rattlebell/proof-system/proof-system';

import { collectEachResult } from '@rattlebell/contract/errors';
import { formatPackageDisplayName } from '@rattlebell/contract/names';
import { buildProofProject } from '@rattlebell/proof-system/proof-project';

import type { CommandContext } from '../command.ts';
import type { LockedRegistryVersion } from '../lib/locked-packages.ts';
import type { PublishedPackageRequest, ResolvedPackage } from '../resolve/published-package.ts';
import type { CompilerCommandText } from './host.ts';

import { toLockedBuild } from '../lib/compiler-store.ts';
import { loadFolderPrograms } from '../lib/crate-manifests.ts';
import { nameEachMissingDocument, TOOLCHAIN_LIST_TEXT } from '../lib/offline.ts';
import { downloadMissingTarballs, findMissingTarballTexts } from '../lib/package-downloads.ts';
import { loadStoredPackage } from '../lib/stored-package.ts';
import { formatProjectFault } from '../resolve/proof-project.ts';
import { formatResolvedPackage, resolvePublishedPackage } from '../resolve/published-package.ts';
import { findMissingArchiveTexts } from './project-toolchain.ts';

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

type PublishedProjectParams = {
  context: Pick<CommandContext, 'registry' | 'store' | 'report'>;
  resolved: ResolvedPackage;
  commandText: CompilerCommandText;
  // How a person goes on where the source does not fit what the registry says of it, since nobody but its owner can
  // mend it.
  mismatchFix: string;
};

const buildSourceMismatchError = (params: PublishedProjectParams, fault: string): BellError =>
{
  return {
    code: 'manifest-mismatch',
    message: `The source of ${
      formatResolvedPackage(params.resolved)
    } does not fit what the registry says of it: ${fault}.`,
    fix: params.mismatchFix,
  };
};

const loadPublishedPackage = async (
  params: PublishedProjectParams,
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

const getRootVersion = (resolved: ResolvedPackage): LockedRegistryVersion =>
{
  return { name: resolved.name, version: resolved.version.version, integrity: resolved.version.integrity };
};

const listSourceVersions = (resolved: ResolvedPackage): LockedRegistryVersion[] =>
{
  return [getRootVersion(resolved), ...resolved.dependencies];
};

// What an error calls each piece of a run on the version this machine lacks, for a run that downloads none.
export const findMissingBuildTexts = async (params: {
  context: Pick<CommandContext, 'store' | 'compilers'>;
  resolved: ResolvedPackage;
  // null where the list of the toolchains, which says which one builds, is not stored either.
  toolchain: LockedCompilerToolchain | null;
}): Promise<string[]> =>
{
  const tarballTexts = await findMissingTarballTexts(params.context.store, listSourceVersions(params.resolved));
  const toolchainTexts = params.toolchain === null
    ? [TOOLCHAIN_LIST_TEXT]
    : await findMissingArchiveTexts(params.context.compilers, toLockedBuild(params.toolchain));

  return [...tarballTexts, ...toolchainTexts];
};

// The crates of the version and of every package below it, each in its folder of the package store, once the archives
// the store lacks are there. Every archive is verified before anything reads it.
export const loadPublishedProject = async (params: PublishedProjectParams): Promise<BellResult<ProofProject>> =>
{
  const downloaded = await downloadMissingTarballs({
    context: params.context,
    versions: listSourceVersions(params.resolved),
  });

  if (!downloaded.success)
  {
    return downloaded;
  }

  const root = getRootVersion(params.resolved);
  const packages = await collectEachResult([...params.resolved.dependencies, root], (version) =>
  {
    return loadPublishedPackage(params, version);
  });

  if (!packages.success)
  {
    return packages;
  }

  const programs = await loadFolderPrograms(params.context.store.getPackageFolderPath(root));

  if (!programs.success)
  {
    return programs;
  }

  const built = buildProofProject({ rootName: root.name, packages: packages.value, programs: programs.value });

  return built.kind === 'built'
    ? { success: true, value: built.project }
    : { success: false, error: buildSourceMismatchError(params, formatProjectFault(built, 'the registry')) };
};
