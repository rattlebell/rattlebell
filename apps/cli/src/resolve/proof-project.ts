import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { ProofProjectUnread } from '@rattlebell/proof-system/proof-crate';
import type { ProofProjectFault, ProofProjectResult } from '@rattlebell/proof-system/proof-project';
import type { ProofCrate, ProofProject } from '@rattlebell/proof-system/proof-system';

import type { DependencyPrograms } from './run-choice.ts';

import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { formatPackageDisplayName } from '@rattlebell/contract/names';
import { collectReachableNames } from '@rattlebell/proof-system/crate/graph';

import { buildFileSystemError } from '../lib/file-system-error.ts';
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
export const formatProjectFault = (fault: ProofProjectFault, listText: string): string =>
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

// What an error of the file system calls the read of each part of a package, before the folder of the package.
export const packageReadActions: Record<ProofProjectUnread['part'], string> = {
  'internal-crates': 'read the internal crates of',
  programs: 'read the programs of',
};

export const buildUnreadProjectError = (unread: ProofProjectUnread): BellError =>
{
  return buildFileSystemError({
    action: packageReadActions[unread.part],
    path: unread.source.folderPath,
    systemCode: unread.code,
  });
};

// Words how the load of an installed project ended.
export const proofProjectOutcomeToResult = (params: {
  outcome: ProofProjectResult | ProofProjectUnread;
  projectFolderPath: string;
  // The command a fix runs after the install.
  rerunCommandLine: string;
}): BellResult<ProofProject> =>
{
  switch (params.outcome.kind)
  {
    case 'built':
    {
      return { success: true, value: params.outcome.project };
    }
    case 'unread':
    {
      return { success: false, error: buildUnreadProjectError(params.outcome) };
    }
    case 'package-missing':
    {
      return {
        success: false,
        error: buildNotInstalledError({
          message:
            `The crate ${params.outcome.dependentName} depends on ${params.outcome.name}, which ${LOCKFILE_FILE_NAME} does not hold.`,
          projectFolderPath: params.projectFolderPath,
          rerunCommandLine: params.rerunCommandLine,
        }),
      };
    }
    case 'cycle':
    {
      return { success: false, error: buildCycleError(params.outcome.names) };
    }
    case 'package-unreached':
    {
      return {
        success: false,
        error: buildNotInstalledError({
          message:
            `${LOCKFILE_FILE_NAME} holds the crate ${params.outcome.name}, which no crate of the project depends on any more.`,
          projectFolderPath: params.projectFolderPath,
          rerunCommandLine: params.rerunCommandLine,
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
