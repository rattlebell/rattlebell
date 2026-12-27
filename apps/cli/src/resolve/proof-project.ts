import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { ProofPackage } from '@rattlebell/proof-system/proof-project';
import type { PackagePrograms, ProofProject } from '@rattlebell/proof-system/proof-system';

import type { InstalledCrates } from '../lib/crate-manifests.ts';

import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { getDirectDependencies, MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { findOwnEntry, listPackageNames, listSortedPackageEntries } from '@rattlebell/contract/names';
import { buildProofProject } from '@rattlebell/proof-system/proof-project';

import { collectReachableNames } from '../lib/locked-packages.ts';
import { buildCrateLinkFolderPath } from './crate-links.ts';
import { buildNotInstalledError } from './installed-packages.ts';

const buildCycleError = (cycleNames: PackageName[]): BellError =>
{
  return {
    code: 'resolution-conflict',
    message: `The crates depend on each other in a cycle: ${cycleNames.join(' → ')}.`,
    fix:
      `Remove one dependency of that cycle from the ${MANIFEST_FILE_NAME} that declares it, then run \`bell install\` and the same command again.`,
  };
};

// The crates of the lockfile, each in the folder of its link.
const listLockedPackages = (installed: InstalledCrates): ProofPackage[] =>
{
  return listSortedPackageEntries(installed.crateManifests).map(([name, manifest]) =>
  {
    return { manifest: manifest, folderPath: buildCrateLinkFolderPath(installed.project.folderPath, name) };
  });
};

const buildRootedProofProject = (params: {
  // Of the project of the run, where a fix runs the install.
  projectFolderPath: string;
  // The command a fix runs after the install.
  rerunCommandLine: string;
  crates: Parameters<typeof buildProofProject>[0];
}): BellResult<ProofProject> =>
{
  const result = buildProofProject(params.crates);

  switch (result.kind)
  {
    case 'built':
    {
      return { success: true, value: result.project };
    }
    case 'package-missing':
    {
      return {
        success: false,
        error: buildNotInstalledError({
          message:
            `The crate ${result.dependentName} depends on ${result.name}, which ${LOCKFILE_FILE_NAME} does not hold.`,
          projectFolderPath: params.projectFolderPath,
          rerunCommandLine: params.rerunCommandLine,
        }),
      };
    }
    case 'cycle':
    {
      return { success: false, error: buildCycleError(result.names) };
    }
    case 'package-unreached':
    {
      return {
        success: false,
        error: buildNotInstalledError({
          message:
            `${LOCKFILE_FILE_NAME} holds the crate ${result.name}, which no crate of the project depends on any more.`,
          projectFolderPath: params.projectFolderPath,
          rerunCommandLine: params.rerunCommandLine,
        }),
      };
    }
  }
};

// The project as the proof system takes it; rerunCommandLine is the command a fix runs after the install.
export const buildInstalledProofProject = (
  installed: InstalledCrates,
  rerunCommandLine: string,
): BellResult<ProofProject> =>
{
  const { project, programs } = installed;

  return buildRootedProofProject({
    projectFolderPath: project.folderPath,
    rerunCommandLine: rerunCommandLine,
    crates: {
      rootName: project.manifest.name,
      packages: [...listLockedPackages(installed), { manifest: project.manifest, folderPath: project.folderPath }],
      programs: programs,
    },
  });
};

// A dependency of the project as the root, with the locked packages below it alone.
export const buildDependencyProofProject = (params: {
  installed: InstalledCrates;
  // One of the crates of the lockfile.
  name: PackageName;
  // Of the dependency, as loadFolderPrograms of lib/crate-manifests.ts reads them.
  programs: PackagePrograms;
  // The command a fix runs after the install.
  rerunCommandLine: string;
}): BellResult<ProofProject> =>
{
  const reachedNames = collectReachableNames({
    startNames: [params.name],
    getNextNames: (name) =>
    {
      const manifest = findOwnEntry(params.installed.crateManifests, name);

      return manifest === null ? [] : listPackageNames(getDirectDependencies(manifest));
    },
  });

  return buildRootedProofProject({
    projectFolderPath: params.installed.project.folderPath,
    rerunCommandLine: params.rerunCommandLine,
    crates: {
      rootName: params.name,
      packages: listLockedPackages(params.installed).filter((locked) => reachedNames.has(locked.manifest.name)),
      programs: params.programs,
    },
  });
};
