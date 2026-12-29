import type { BellError } from '@rattlebell/contract/errors';
import type { LockedPackage, LockfileFormat2 } from '@rattlebell/contract/lockfile';

import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { formatPackageDisplayName, listSortedPackageEntries } from '@rattlebell/contract/names';
import { formatVersionList } from '@rattlebell/resolver/version-refusals';

import type { LinkedFolder } from '../lib/links.ts';

import { formatLockedPackage } from '../lib/locked-packages.ts';

export const formatInstallFix = (params: {
  installCommandLine: string;
  projectFolderPath: string;
  rerunCommandLine: string;
}): string =>
{
  return `Run \`${params.installCommandLine}\` in ${params.projectFolderPath}, then run \`${params.rerunCommandLine}\` again.`;
};

export const buildNotInstalledError = (params: {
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

const isLockedFolder = (locked: LockedPackage, linkedFolder: LinkedFolder): boolean =>
{
  switch (locked.source)
  {
    case 'registry':
      return linkedFolder.stored?.version === locked.version && linkedFolder.stored.integrity === locked.integrity;
    // Its path alone, since a path dependency may live in a folder that also reads as one of a store.
    case 'path':
      return linkedFolder.path === locked.path;
  }
};

const formatLinkedFolder = (locked: LockedPackage, linkedFolder: LinkedFolder): string =>
{
  const { path, stored } = linkedFolder;

  if (stored === null)
  {
    return `path ${path}`;
  }

  return locked.source === 'registry' && stored.version === locked.version
    ? `${stored.version} without the locked integrity`
    : stored.version;
};

// Null where each locked package is linked to the source the lockfile names; linkedFolders is keyed by the name of the
// link.
export const findInstallFault = (params: {
  projectFolderPath: string;
  lockfile: LockfileFormat2;
  linkedFolders: Map<string, LinkedFolder>;
  rerunCommandLine: string;
}): BellError | null =>
{
  const faultTexts = listSortedPackageEntries(params.lockfile.packages).flatMap(([name, locked]): string[] =>
  {
    const linkedFolder = params.linkedFolders.get(name);

    if (linkedFolder !== undefined && isLockedFolder(locked, linkedFolder))
    {
      return [];
    }

    const installedText = linkedFolder === undefined
      ? 'not installed'
      : `installed: ${formatLinkedFolder(locked, linkedFolder)}`;

    return [`${formatPackageDisplayName(name)} ${formatLockedPackage(locked)} (${installedText})`];
  });

  if (faultTexts.length === 0)
  {
    return null;
  }

  return buildNotInstalledError({
    message: `${LOCKFILE_FILE_NAME} locks packages the project does not hold: ${formatVersionList(faultTexts)}.`,
    projectFolderPath: params.projectFolderPath,
    rerunCommandLine: params.rerunCommandLine,
  });
};
