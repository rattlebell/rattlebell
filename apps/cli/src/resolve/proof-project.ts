import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { ProofProject } from '@rattlebell/proof-system/proof-system';

import type { InstalledCrates } from '../lib/crate-manifests.ts';

import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { listSortedPackageEntries } from '@rattlebell/contract/names';
import { buildProofProject } from '@rattlebell/proof-system/proof-project';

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

// The project as the proof system takes it, each crate of the lockfile in the folder of its link.
export const buildInstalledProofProject = (installed: InstalledCrates): BellResult<ProofProject> =>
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
      return { success: true, value: result.project };
    case 'package-missing':
      return { success: false, error: buildNotInstalledError(result.name, result.dependentName) };
    case 'cycle':
      return { success: false, error: buildCycleError(result.names) };
    case 'package-unreached':
      return { success: false, error: buildUnreachedError(result.name) };
  }
};
