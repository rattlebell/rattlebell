import { randomUUID } from 'node:crypto';
import { readdir, realpath, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import type { BellResult } from '@rattlebell/contract/errors';
import type { LockedPackage, LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { PackageName } from '@rattlebell/contract/names';

import { listPackageEntries, packageNameSchema } from '@rattlebell/contract/names';

import type { PackageStore, StoredVersion } from './store.ts';

import { CRATE_LINKS_FOLDER_PATH } from '../resolve/crate-links.ts';
import {
  ABSENT_SYSTEM_CODES,
  attemptFileSystemCall,
  attemptFileSystemCallTolerating,
  createProjectFolder,
  loadLinkTarget,
  saveLinkAtomically,
} from './file-system.ts';
import { toProjectRelativePath } from './project.ts';
import { fromPackageFolderPath } from './store.ts';

// What a call of saveCrateLinks did to the links; a crate it names in neither list kept its link.
export type CrateLinkChanges = {
  added: PackageName[];
  replaced: PackageName[];
  // The crates whose stale link it deleted. A stale entry that is no link of a crate, such as a .DS_Store or the dot
  // link of an interrupted call, is deleted and not listed.
  removed: PackageName[];
};

export type CrateLinkTarget = {
  // The name of the crate, for a link saveCrateLinks wrote.
  linkName: string;
  // The path the link holds, absolute as saveCrateLinks writes it.
  linkTargetPath: string;
  realPath: string;
};

// What the target of a link says of the package there, without a read of its files.
export type LinkedFolder = {
  // Relative to the project, as the lockfile writes a path.
  path: string;
  // What its place in a store names; null for a folder of no store.
  stored: StoredVersion | null;
};

// One target per link in .rattlebell/crates/ of the project that reaches a folder; empty when the project holds no such folder.
export const loadCrateLinkTargets = async (projectFolderPath: string): Promise<BellResult<CrateLinkTarget[]>> =>
{
  const cratesFolderPath = join(projectFolderPath, CRATE_LINKS_FOLDER_PATH);
  const entries = await attemptFileSystemCallTolerating({
    action: 'list the folder',
    path: cratesFolderPath,
    toleratedSystemCodes: ABSENT_SYSTEM_CODES,
    call: () => readdir(cratesFolderPath, { withFileTypes: true }),
  });

  if (!entries.success)
  {
    return entries;
  }

  // A junction on Windows lists as a symbolic link.
  const links = (entries.value ?? []).filter((entry) => entry.isSymbolicLink());
  const targets: CrateLinkTarget[] = [];

  for (const entry of links)
  {
    const linkPath = join(cratesFolderPath, entry.name);
    const linkTargetPath = await loadLinkTarget(linkPath);

    if (!linkTargetPath.success)
    {
      return linkTargetPath;
    }

    if (linkTargetPath.value === null)
    {
      continue;
    }

    // A link that reaches nothing, one whose way holds a file, and one gone since the listing all name nothing.
    const realPath = await attemptFileSystemCallTolerating({
      action: 'resolve the link',
      path: linkPath,
      toleratedSystemCodes: ABSENT_SYSTEM_CODES,
      call: () => realpath(linkPath),
    });

    if (!realPath.success)
    {
      return realPath;
    }

    if (realPath.value !== null)
    {
      targets.push({ linkName: entry.name, linkTargetPath: linkTargetPath.value, realPath: realPath.value });
    }
  }

  return { success: true, value: targets };
};

const getLinkTargetFolderPath = (params: {
  name: PackageName;
  entry: LockedPackage;
  projectFolderPath: string;
  getPackageFolderPath: PackageStore['getPackageFolderPath'];
}): string =>
{
  switch (params.entry.source)
  {
    case 'registry':
    {
      return params.getPackageFolderPath({
        name: params.name,
        version: params.entry.version,
        integrity: params.entry.integrity,
      });
    }
    case 'path':
    {
      return resolve(params.projectFolderPath, params.entry.path);
    }
  }
};

export const buildTargetFolderPaths = (params: {
  lockfile: LockfileFormat2;
  projectFolderPath: string;
  getPackageFolderPath: PackageStore['getPackageFolderPath'];
}): Record<PackageName, string> =>
{
  const targets = listPackageEntries(params.lockfile.packages).map(([name, entry]): [PackageName, string] =>
  {
    const targetFolderPath = getLinkTargetFolderPath({
      name: name,
      entry: entry,
      projectFolderPath: params.projectFolderPath,
      getPackageFolderPath: params.getPackageFolderPath,
    });

    return [name, targetFolderPath];
  });

  return Object.fromEntries(targets);
};

export const linkTargetToLinkedFolder = (projectFolderPath: string, target: CrateLinkTarget): LinkedFolder =>
{
  return {
    path: toProjectRelativePath(projectFolderPath, target.linkTargetPath),
    stored: fromPackageFolderPath(target.linkTargetPath, target.linkName),
  };
};

// Makes .rattlebell/crates/ of the project hold one link per crate name, each to its folder, and nothing else.
export const saveCrateLinks = async (params: {
  projectFolderPath: string;
  targetFolderPaths: Record<PackageName, string>;
}): Promise<BellResult<CrateLinkChanges>> =>
{
  const cratesFolderPath = join(params.projectFolderPath, CRATE_LINKS_FOLDER_PATH);
  const created = await createProjectFolder({
    projectFolderPath: params.projectFolderPath,
    folderPath: cratesFolderPath,
  });

  if (!created.success)
  {
    return created;
  }

  const entries = await attemptFileSystemCall({
    action: 'list the folder',
    path: cratesFolderPath,
    call: () => readdir(cratesFolderPath, { withFileTypes: true }),
  });

  if (!entries.success)
  {
    return entries;
  }

  const blockingFolder = entries.value.find((entry) => entry.isDirectory());

  if (blockingFolder !== undefined)
  {
    const blockingFolderPath = join(cratesFolderPath, blockingFolder.name);

    return {
      success: false,
      error: {
        code: 'crate-links-blocked',
        message:
          `The folder ${blockingFolderPath} stands in ${cratesFolderPath}, where rattlebell keeps only links to crates, and rattlebell never deletes a folder of a project.`,
        fix:
          `Move the folder ${blockingFolderPath} out of ${cratesFolderPath}, keeping what it holds if it is needed, then run the same bell command again.`,
      },
    };
  }

  const changes: CrateLinkChanges = { added: [], replaced: [], removed: [] };
  const targetEntries = listPackageEntries(params.targetFolderPaths);
  const crateNames = new Set<string>(targetEntries.map(([crateName]) => crateName));

  for (const entry of entries.value)
  {
    if (crateNames.has(entry.name))
    {
      continue;
    }

    const entryPath = join(cratesFolderPath, entry.name);
    const deleted = await attemptFileSystemCall({
      action: 'delete the entry',
      path: entryPath,
      call: () => unlink(entryPath),
    });

    if (!deleted.success)
    {
      return deleted;
    }

    const staleCrateName = packageNameSchema.safeParse(entry.name);

    if (entry.isSymbolicLink() && staleCrateName.success)
    {
      changes.removed.push(staleCrateName.data);
    }
  }

  for (const [crateName, targetFolderPath] of targetEntries)
  {
    const linkPath = join(cratesFolderPath, crateName);
    const absoluteTargetFolderPath = resolve(targetFolderPath);
    const entry = entries.value.find((candidate) => candidate.name === crateName);

    if (entry !== undefined && entry.isSymbolicLink())
    {
      const currentTarget = await loadLinkTarget(linkPath);

      if (!currentTarget.success)
      {
        return currentTarget;
      }

      if (currentTarget.value === absoluteTargetFolderPath)
      {
        continue;
      }
    }

    // A dot link an interrupted call left behind is removed by the next call, since no crate name names it.
    const saved = await saveLinkAtomically({
      linkPath: linkPath,
      temporaryLinkPath: join(cratesFolderPath, `.${crateName}.${randomUUID()}`),
      targetPath: absoluteTargetFolderPath,
    });

    if (!saved.success)
    {
      return saved;
    }

    if (entry === undefined)
    {
      changes.added.push(crateName);
    }
    else
    {
      changes.replaced.push(crateName);
    }
  }

  return { success: true, value: changes };
};
