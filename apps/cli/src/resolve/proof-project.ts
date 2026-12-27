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

const buildNotInstalledError = (missingName: PackageName, dependentName: PackageName): BellError =>
{
  return {
    code: 'not-installed',
    message: `The crate ${dependentName} depends on ${missingName}, which ${LOCKFILE_FILE_NAME} does not hold.`,
    fix: 'Run `bell install` in the folder of the project, then run the same command again.',
  };
};

const buildCycleError = (cycleNames: PackageName[]): BellError =>
{
  return {
    code: 'resolution-conflict',
    message: `The crates depend on each other in a cycle: ${cycleNames.join(' → ')}.`,
    fix:
      `Remove one dependency of that cycle from the ${MANIFEST_FILE_NAME} that declares it, then run \`bell install\` and the same command again.`,
  };
};

const buildUnreachedError = (name: PackageName): BellError =>
{
  return {
    code: 'not-installed',
    message: `${LOCKFILE_FILE_NAME} holds the crate ${name}, which no crate of the project depends on any more.`,
    fix:
      `Run \`bell install\` in the folder of the project, which brings ${LOCKFILE_FILE_NAME} up to date, then run the same command again.`,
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

const buildRootedProofProject = (params: Parameters<typeof buildProofProject>[0]): BellResult<ProofProject> =>
{
  const result = buildProofProject(params);

  switch (result.kind)
  {
    case 'built':
      return { success: true, value: result.project };
    case 'package-missing':
      return { success: false, error: buildNotInstalledError(result.name, result.dependentName) };
    case 'cycle':
      return { success: false, error: buildCycleError(result.names) };
    case 'package-unreached':
      return { success: false, error: buildUnreachedError(result.name) };
  }
};

// The project as the proof system takes it.
export const buildInstalledProofProject = (installed: InstalledCrates): BellResult<ProofProject> =>
{
  const { project, programs } = installed;

  return buildRootedProofProject({
    rootName: project.manifest.name,
    packages: [...listLockedPackages(installed), { manifest: project.manifest, folderPath: project.folderPath }],
    programs: programs,
  });
};

// A dependency of the project as the root, with the locked packages below it alone.
export const buildDependencyProofProject = (params: {
  installed: InstalledCrates;
  // One of the crates of the lockfile.
  name: PackageName;
  // Of the dependency, as loadFolderPrograms of lib/crate-manifests.ts reads them.
  programs: PackagePrograms;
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
    rootName: params.name,
    packages: listLockedPackages(params.installed).filter((locked) => reachedNames.has(locked.manifest.name)),
    programs: params.programs,
  });
};
