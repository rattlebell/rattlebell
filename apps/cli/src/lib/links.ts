import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readlink, realpath, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';

import { listPackageEntries, packageNameSchema } from '@rattlebell/contract/names';

import { CRATE_LINKS_FOLDER_PATH } from '../resolve/build-plan.ts';
import { attemptFileSystemCall, attemptFileSystemCallTolerating, saveLinkAtomically } from './file-system.ts';

// What a call of saveCrateLinks did to the links; a crate it names in neither list kept its link.
export type CrateLinkChanges = {
  added: PackageName[];
  replaced: PackageName[];
  // The crates whose stale link it deleted. A stale entry that is no link of a crate, such as a .DS_Store or the dot
  // link of an interrupted call, is deleted and not listed.
  removed: PackageName[];
};

export type CrateLinkTarget = {
  // The path the link holds, absolute as saveCrateLinks writes it.
  linkTargetPath: string;
  realPath: string;
};

// One target per link in .rattlebell/crates/ of the project that reaches a folder; empty when the project holds no such folder.
export const loadCrateLinkTargets = async (projectFolderPath: string): Promise<BellResult<CrateLinkTarget[]>> =>
{
  const cratesFolderPath = join(projectFolderPath, CRATE_LINKS_FOLDER_PATH);
  const entries = await attemptFileSystemCallTolerating({
    action: 'list the folder',
    path: cratesFolderPath,
    toleratedSystemCodes: ['ENOENT'],
    call: () => readdir(cratesFolderPath, { withFileTypes: true }),
  });

  if (!entries.success)
  {
    return entries;
  }

  if (entries.value === null)
  {
    return { success: true, value: [] };
  }

  const targets: CrateLinkTarget[] = [];

  // A junction on Windows lists as a symbolic link.
  for (const entry of entries.value.filter((candidate) => candidate.isSymbolicLink()))
  {
    const linkPath = join(cratesFolderPath, entry.name);
    // ENOENT stands for a link that reaches nothing and for an entry gone since the listing; both name nothing.
    const linkTargetPath = await attemptFileSystemCallTolerating({
      action: 'read the link',
      path: linkPath,
      toleratedSystemCodes: ['ENOENT'],
      call: () => readlink(linkPath),
    });

    if (!linkTargetPath.success)
    {
      return linkTargetPath;
    }

    if (linkTargetPath.value === null)
    {
      continue;
    }

    const realPath = await attemptFileSystemCallTolerating({
      action: 'resolve the link',
      path: linkPath,
      toleratedSystemCodes: ['ENOENT'],
      call: () => realpath(linkPath),
    });

    if (!realPath.success)
    {
      return realPath;
    }

    if (realPath.value !== null)
    {
      targets.push({ linkTargetPath: linkTargetPath.value, realPath: realPath.value });
    }
  }

  return { success: true, value: targets };
};

// Makes .rattlebell/crates/ of the project hold one link per crate name, each to its folder, and nothing else.
export const saveCrateLinks = async (params: {
  projectFolderPath: string;
  targetFolderPaths: Record<PackageName, string>;
}): Promise<BellResult<CrateLinkChanges>> =>
{
  const cratesFolderPath = join(params.projectFolderPath, CRATE_LINKS_FOLDER_PATH);
  const created = await attemptFileSystemCall({
    action: 'create the folder',
    path: cratesFolderPath,
    call: () => mkdir(cratesFolderPath, { recursive: true }),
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
      const currentTarget = await attemptFileSystemCall({
        action: 'read the link',
        path: linkPath,
        call: () => readlink(linkPath),
      });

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
      targetFolderPath: absoluteTargetFolderPath,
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
