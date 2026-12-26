import type { BellResult } from '@rattlebell/contract/errors';
import type { ProjectManifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { PackagePrograms } from '@rattlebell/proof-system/proof-system';

import { listSortedPackageEntries } from '@rattlebell/contract/names';
import { loadPackagePrograms } from '@rattlebell/proof-system/package-programs';

import type { CompilerCommandText } from '../toolchain/host.ts';
import type { InstalledProjectFiles } from './project-files.ts';

import { buildCrateLinkFolderPath } from '../resolve/crate-links.ts';
import { attemptFileSystemCall } from './file-system.ts';
import { loadInstalledProjectFiles } from './project-files.ts';
import { loadInstalledManifest, loadPathManifest } from './project.ts';

export type InstalledCrates = InstalledProjectFiles & {
  crateManifests: Record<PackageName, ProjectManifest>;
  // Of the project itself; those of a crate below it are no part of the project.
  programs: PackagePrograms;
};

// Beside the files, the programs of the project and the manifest of each crate the lockfile locks, read through its link
// in the project; rerunCommandLine is the command a fix runs again.
export const loadLockedCrates = async (
  files: InstalledProjectFiles,
  rerunCommandLine: string,
): Promise<BellResult<InstalledCrates>> =>
{
  const { project, lockfile } = files;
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
          fix: `Run \`bell install\` in ${project.folderPath}, then run \`${rerunCommandLine}\` again.`,
        },
      };
    }

    if (!manifest.success)
    {
      return manifest;
    }

    crateManifests[name] = manifest.value;
  }

  const programs = await attemptFileSystemCall({
    action: 'read the programs of',
    path: project.folderPath,
    call: () => loadPackagePrograms(project.folderPath),
  });

  if (!programs.success)
  {
    return programs;
  }

  return {
    success: true,
    value: { project: project, lockfile: lockfile, crateManifests: crateManifests, programs: programs.value },
  };
};

// As loadLockedCrates, for the nearest project upward.
export const loadInstalledCrates = async (
  startFolderPath: string,
  commandText: CompilerCommandText,
): Promise<BellResult<InstalledCrates>> =>
{
  const files = await loadInstalledProjectFiles(startFolderPath, commandText);

  return files.success ? loadLockedCrates(files.value, commandText) : files;
};
