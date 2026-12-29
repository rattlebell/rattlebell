import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { ProofProjectResult } from '@rattlebell/proof-system/proof-project';
import type { ProofCrate, ProofProject } from '@rattlebell/proof-system/proof-system';

import type { InstalledCrates } from '../lib/crate-manifests.ts';
import type { DependencyPrograms } from './run-choice.ts';

import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { formatPackageDisplayName, listSortedPackageEntries } from '@rattlebell/contract/names';
import { buildProofProject } from '@rattlebell/proof-system/proof-project';

import { collectReachableNames } from '../lib/locked-packages.ts';
import { buildCrateLinkFolderPath } from './crate-links.ts';
import { buildNotInstalledError } from './installed-packages.ts';

export const buildCycleError = (cycleNames: PackageName[]): BellError =>
{
  return {
    code: 'resolution-conflict',
    message: `The crates depend on each other in a cycle: ${cycleNames.join(' → ')}.`,
    fix:
      `Remove one dependency of that cycle from the ${MANIFEST_FILE_NAME} that declares it, then run \`bell install\` and the same command again.`,
  };
};

// A sentence without its full stop. listText is what says which packages there are, such as "the registry".
export const formatProjectFault = (
  fault: Exclude<ProofProjectResult, { kind: 'built'; }>,
  listText: string,
): string =>
{
  switch (fault.kind)
  {
    case 'package-missing':
      return `${formatPackageDisplayName(fault.dependentName)} depends on ${
        formatPackageDisplayName(fault.name)
      }, which ${listText} does not list`;
    case 'cycle':
      return `packages depend on each other in a cycle, ${fault.names.map(formatPackageDisplayName).join(' → ')}`;
    case 'package-unreached':
      return `no package depends on ${formatPackageDisplayName(fault.name)}, which ${listText} lists`;
  }
};

// The project as the proof system takes it, each crate of the lockfile in the folder of its link; rerunCommandLine is the
// command a fix runs after the install.
export const buildInstalledProofProject = (
  installed: InstalledCrates,
  rerunCommandLine: string,
): BellResult<ProofProject> =>
{
  const { project, crateManifests, programs } = installed;
  const lockedPackages = listSortedPackageEntries(crateManifests).map(([name, manifest]) =>
  {
    return { manifest: manifest, folderPath: buildCrateLinkFolderPath(project.folderPath, name) };
  });
  const result = buildProofProject({
    rootName: project.manifest.name,
    packages: [...lockedPackages, { manifest: project.manifest, folderPath: project.folderPath }],
    programs: programs,
  });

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
          projectFolderPath: project.folderPath,
          rerunCommandLine: rerunCommandLine,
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
          projectFolderPath: project.folderPath,
          rerunCommandLine: rerunCommandLine,
        }),
      };
    }
  }
};

// The crate of the name and every one below it, in the order of the project.
export const listCratesFrom = (project: ProofProject, name: PackageName): ProofCrate[] =>
{
  const reachedNames = collectReachableNames({
    startNames: [name],
    getNextNames: (reachedName) => project.crates.find((crate) => crate.name === reachedName)?.dependencyNames ?? [],
  });

  return project.crates.filter((crate) => reachedNames.has(crate.name));
};

// The part of the project below a dependency, with that one as the root: it stays the last of its part, since nothing it
// depends on depends on it.
export const buildDependencyProofProject = (
  project: ProofProject,
  dependency: Pick<DependencyPrograms, 'name' | 'programs'>,
): ProofProject =>
{
  return { crates: listCratesFrom(project, dependency.name), programs: dependency.programs };
};
