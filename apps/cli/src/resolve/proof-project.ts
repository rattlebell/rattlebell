import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { ProofProjectUnread } from '@rattlebell/proof-system/proof-crate';
import type { ProofProjectResult } from '@rattlebell/proof-system/proof-project';
import type { ProofProject } from '@rattlebell/proof-system/proof-system';

import type { DependencyPrograms } from './run-choice.ts';

import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';

import { buildFileSystemError } from '../lib/file-system-error.ts';
import { collectReachableNames } from '../lib/locked-packages.ts';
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

// The part of the project below a dependency, with that one as the root: it stays the last of its part, since nothing it
// depends on depends on it.
export const buildDependencyProofProject = (
  project: ProofProject,
  dependency: Pick<DependencyPrograms, 'name' | 'programs'>,
): ProofProject =>
{
  const reachedNames = collectReachableNames({
    startNames: [dependency.name],
    getNextNames: (name) => project.crates.find((crate) => crate.name === name)?.dependencyNames ?? [],
  });

  return {
    crates: project.crates.filter((crate) => reachedNames.has(crate.name)),
    programs: dependency.programs,
  };
};
