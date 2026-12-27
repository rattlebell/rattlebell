import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { ProofProject } from '@rattlebell/proof-system/proof-system';

import type { InstalledCrates } from '../lib/crate-manifests.ts';

import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { listSortedPackageEntries } from '@rattlebell/contract/names';
import { buildProofProject } from '@rattlebell/proof-system/proof-project';

import { buildCrateLinkFolderPath } from './crate-links.ts';
import { formatInstallFix } from './installed-packages.ts';

const buildNotInstalledError = (params: {
  message: string;
  projectFolderPath: string;
  rerunCommandLine: string;
}): BellError =>
{
  return {
    code: 'not-installed',
    message: params.message,
    fix: formatInstallFix({
      installCommandLine: 'bell install',
      projectFolderPath: params.projectFolderPath,
      rerunCommandLine: params.rerunCommandLine,
    }),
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
