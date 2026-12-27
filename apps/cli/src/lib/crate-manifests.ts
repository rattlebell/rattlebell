import type { BellResult } from '@rattlebell/contract/errors';
import type { ProjectManifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { PackagePrograms } from '@rattlebell/proof-system/proof-system';

import { listSortedPackageEntries } from '@rattlebell/contract/names';
import { loadPackagePrograms } from '@rattlebell/proof-system/package-programs';

import type { LinkedFolder } from './links.ts';
import type { InstalledProjectFiles } from './project-files.ts';

import { buildCrateLinkFolderPath } from '../resolve/crate-links.ts';
import { findInstallFault, formatInstallFix } from '../resolve/installed-packages.ts';
import { attemptFileSystemCall } from './file-system.ts';
import { linkTargetToLinkedFolder, loadCrateLinkTargets } from './links.ts';
import { loadInstalledProjectFiles } from './project-files.ts';
import { loadInstalledManifest, loadPathManifest } from './project.ts';

export type InstalledCrates = InstalledProjectFiles & {
  crateManifests: Record<PackageName, ProjectManifest>;
  // Of the project itself; those of a crate below it are no part of the project.
  programs: PackagePrograms;
};

export const loadFolderPrograms = (folderPath: string): Promise<BellResult<PackagePrograms>> =>
{
  return attemptFileSystemCall({
    action: 'read the programs of',
    path: folderPath,
    call: () => loadPackagePrograms(folderPath),
  });
};

// The files and the programs of the nearest project upward and the manifest of each crate its lockfile locks, read
// through its link in the project; rerunCommandLine is the command a fix runs after the install. It ends with
// not-installed where a link leads to another source than the lockfile names.
export const loadInstalledCrates = async (
  startFolderPath: string,
  rerunCommandLine: string,
): Promise<BellResult<InstalledCrates>> =>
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

  const crateManifests: Record<PackageName, ProjectManifest> = {};

  for (const [name, lockedPackage] of listSortedPackageEntries(lockfile.packages))
  {
    const linkFolderPath = buildCrateLinkFolderPath(project.folderPath, name);
    const manifest = lockedPackage.source === 'registry'
      ? await loadInstalledManifest(linkFolderPath)
      : await loadPathManifest(linkFolderPath);

    if (!manifest.success && manifest.error.code === 'manifest-not-found')
    {
      return {
        success: false,
        error: {
          code: 'not-installed',
          message: `The crate ${name} is not installed: its link ${linkFolderPath} holds no rattlebell.json.`,
          fix: formatInstallFix({
            installCommandLine: 'bell install',
            projectFolderPath: project.folderPath,
            rerunCommandLine: rerunCommandLine,
          }),
        },
      };
    }

    if (!manifest.success)
    {
      return manifest;
    }

    crateManifests[name] = manifest.value;
  }

  const programs = await loadFolderPrograms(project.folderPath);

  if (!programs.success)
  {
    return programs;
  }

  return {
    success: true,
    value: { project: project, lockfile: lockfile, crateManifests: crateManifests, programs: programs.value },
  };
};
