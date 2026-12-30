import type { BellResult } from '@rattlebell/contract/errors';
import type { InternalCrateName, PackageName, ProgramName } from '@rattlebell/contract/names';
import type { PackageRules } from '@rattlebell/proof-system/package/rules';
import type { ProofCrateSource } from '@rattlebell/proof-system/proof-crate';
import type { CrateFolder, PackageEntries, PackagePrograms, ProofCrate } from '@rattlebell/proof-system/proof-system';

import { collectEachResult } from '@rattlebell/contract/errors';
import { listSortedPackageEntries } from '@rattlebell/contract/names';
import { loadInternalCrateFolders } from '@rattlebell/proof-system/package/internal-crates';
import { loadProgramFolders } from '@rattlebell/proof-system/package/programs';
import { dependencyRules, projectRules } from '@rattlebell/proof-system/package/rules';
import { attemptProofCrate, loadProofPrograms } from '@rattlebell/proof-system/proof-crate';

import type { LinkedFolder } from './links.ts';
import type { InstalledProjectFiles } from './project-files.ts';

import { buildCrateLinkFolderPath } from '../resolve/crate-links.ts';
import { buildNotInstalledError, findInstallFault } from '../resolve/installed-packages.ts';
import { buildUnreadProjectError, packageReadActions } from '../resolve/proof-project.ts';
import { attemptFileSystemCall } from './file-system.ts';
import { linkTargetToLinkedFolder, loadCrateLinkTargets } from './links.ts';
import { loadInstalledProjectFiles } from './project-files.ts';
import { loadInstalledManifest, loadPathManifest } from './project.ts';

export type LockedPackageSource = {
  // The one in the lockfile, which the manifest in the folder may contradict.
  lockedName: PackageName;
  source: ProofCrateSource;
};

export type InstalledPackages = InstalledProjectFiles & {
  // The package of the project itself.
  rootSource: ProofCrateSource;
  // In the order of their names.
  lockedPackages: LockedPackageSource[];
};

export const loadSourceCrate = async (source: ProofCrateSource): Promise<BellResult<ProofCrate>> =>
{
  const crate = await attemptProofCrate(source);

  return crate.success ? crate : { success: false, error: buildUnreadProjectError(crate.error) };
};

// The programs of a package loadSourceCrate loaded, by the rules of its source.
export const loadCratePrograms = (crate: ProofCrate, rules: PackageRules): Promise<BellResult<PackagePrograms>> =>
{
  return attemptFileSystemCall({
    action: packageReadActions.programs,
    path: crate.folderPath,
    call: () => loadProofPrograms(crate, rules),
  });
};

// The programs of the folder a person works in, with every fault a build of it ends with, and without a read of any
// source.
export const loadFolderPrograms = (params: {
  folderPath: string;
  packageName: PackageName;
  rootFilePath: string;
}): Promise<BellResult<PackageEntries<CrateFolder<ProgramName>>>> =>
{
  return attemptFileSystemCall({
    action: packageReadActions.programs,
    path: params.folderPath,
    call: () =>
    {
      return loadProgramFolders({
        packageName: params.packageName,
        rootFilePath: params.rootFilePath,
        packageFolderPath: params.folderPath,
        rules: projectRules,
      });
    },
  });
};

// The internal crates of that folder, also before it has a manifest that names its package.
export const loadFolderInternalCrates = (
  folderPath: string,
  packageName: PackageName,
): Promise<BellResult<PackageEntries<CrateFolder<InternalCrateName>>>> =>
{
  return attemptFileSystemCall({
    action: packageReadActions['internal-crates'],
    path: folderPath,
    call: () =>
    {
      return loadInternalCrateFolders({
        packageName: packageName,
        packageFolderPath: folderPath,
        rules: projectRules,
      });
    },
  });
};

// Each package the lockfile locks, with the manifest behind its link in the project.
const loadLockedPackages = (
  files: InstalledProjectFiles,
  rerunCommandLine: string,
): Promise<BellResult<LockedPackageSource[]>> =>
{
  return collectEachResult(
    listSortedPackageEntries(files.lockfile.packages),
    async ([lockedName, lockedPackage]): Promise<BellResult<LockedPackageSource>> =>
    {
      const linkFolderPath = buildCrateLinkFolderPath(files.project.folderPath, lockedName);
      const manifest = lockedPackage.source === 'registry'
        ? await loadInstalledManifest(linkFolderPath)
        : await loadPathManifest(linkFolderPath);

      if (manifest.success)
      {
        return {
          success: true,
          value: {
            lockedName: lockedName,
            source: { manifest: manifest.value, folderPath: linkFolderPath, rules: dependencyRules },
          },
        };
      }

      if (manifest.error.code !== 'manifest-not-found')
      {
        return manifest;
      }

      return {
        success: false,
        error: buildNotInstalledError({
          message: `The crate ${lockedName} is not installed: its link ${linkFolderPath} holds no rattlebell.json.`,
          projectFolderPath: files.project.folderPath,
          rerunCommandLine: rerunCommandLine,
        }),
      };
    },
  );
};

// The files of the nearest project upward, and the manifest and the folder of its package and of each one its lockfile
// locks; it reads no source. rerunCommandLine is the command a fix runs after the install. It ends with not-installed
// where a link leads to another source than the lockfile names.
export const loadInstalledPackages = async (
  startFolderPath: string,
  rerunCommandLine: string,
): Promise<BellResult<InstalledPackages>> =>
{
  const files = await loadInstalledProjectFiles(startFolderPath, rerunCommandLine);

  if (!files.success)
  {
    return files;
  }

  const { project, lockfile } = files.value;
  const linkTargets = await loadCrateLinkTargets(project.folderPath);

  if (!linkTargets.success)
  {
    return linkTargets;
  }

  const linkedFolders = new Map(linkTargets.value.map((target): [string, LinkedFolder] =>
  {
    return [target.linkName, linkTargetToLinkedFolder(project.folderPath, target)];
  }));
  // Before any manifest is read, so a stale link never surfaces as a broken manifest.
  const installFault = findInstallFault({
    projectFolderPath: project.folderPath,
    lockfile: lockfile,
    linkedFolders: linkedFolders,
    rerunCommandLine: rerunCommandLine,
  });

  if (installFault !== null)
  {
    return { success: false, error: installFault };
  }

  const lockedPackages = await loadLockedPackages(files.value, rerunCommandLine);

  if (!lockedPackages.success)
  {
    return lockedPackages;
  }

  return {
    success: true,
    value: {
      project: project,
      lockfile: lockfile,
      rootSource: { manifest: project.manifest, folderPath: project.folderPath, rules: projectRules },
      lockedPackages: lockedPackages.value,
    },
  };
};
