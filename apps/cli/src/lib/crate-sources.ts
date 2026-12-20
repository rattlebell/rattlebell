import type { BellResult } from '@rattlebell/contract/errors';

import { copyFile, mkdir, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { isCrateSourceFolderPath, isCrateSourcePath } from '../resolve/check-plan.ts';
import { attemptFileSystemCall } from './file-system.ts';

const copyCrateSourceFile = async (params: {
  sourcePath: string;
  targetPath: string;
}): Promise<BellResult<null>> =>
{
  const targetFolderPath = dirname(params.targetPath);
  const created = await attemptFileSystemCall({
    action: 'create the folder',
    path: targetFolderPath,
    call: () => mkdir(targetFolderPath, { recursive: true }),
  });

  if (!created.success)
  {
    return created;
  }

  return attemptFileSystemCall({
    action: `copy ${params.sourcePath} to`,
    path: params.targetPath,
    call: async () =>
    {
      await copyFile(params.sourcePath, params.targetPath);

      return null;
    },
  });
};

// relativeFolderPath is null for the folder of the package itself.
const copyCrateSourceFolder = async (params: {
  packageFolderPath: string;
  workspaceCrateFolderPath: string;
  relativeFolderPath: string | null;
}): Promise<BellResult<null>> =>
{
  const folderPath = params.relativeFolderPath === null
    ? params.packageFolderPath
    : join(params.packageFolderPath, params.relativeFolderPath);
  const entries = await attemptFileSystemCall({
    action: 'list the folder',
    path: folderPath,
    call: () => readdir(folderPath, { withFileTypes: true }),
  });

  if (!entries.success)
  {
    return entries;
  }

  for (const entry of entries.value)
  {
    const relativePath = params.relativeFolderPath === null ? entry.name : `${params.relativeFolderPath}/${entry.name}`;

    if (entry.isDirectory() && isCrateSourceFolderPath(relativePath))
    {
      const copied = await copyCrateSourceFolder({
        packageFolderPath: params.packageFolderPath,
        workspaceCrateFolderPath: params.workspaceCrateFolderPath,
        relativeFolderPath: relativePath,
      });

      if (!copied.success)
      {
        return copied;
      }
    }

    // A dirent reads the entry itself, so a symbolic link is neither a file nor a folder here and is never followed.
    if (entry.isFile() && isCrateSourcePath(relativePath))
    {
      const copied = await copyCrateSourceFile({
        sourcePath: join(params.packageFolderPath, relativePath),
        targetPath: join(params.workspaceCrateFolderPath, relativePath),
      });

      if (!copied.success)
      {
        return copied;
      }
    }
  }

  return { success: true, value: null };
};

// Copies each regular file of the package that the rules of Rattle read into the folder of its crate in the workspace;
// a link, a build file, and every other file stay out.
export const copyCrateSources = async (params: {
  packageFolderPath: string;
  workspaceCrateFolderPath: string;
}): Promise<BellResult<null>> =>
{
  return copyCrateSourceFolder({
    packageFolderPath: params.packageFolderPath,
    workspaceCrateFolderPath: params.workspaceCrateFolderPath,
    relativeFolderPath: null,
  });
};
