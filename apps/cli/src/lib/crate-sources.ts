import type { BellError, BellResult } from '@rattlebell/contract/errors';

import type { CrateSourceCopy } from '../resolve/workspace-plan.ts';

import { copyFile, lstat, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { findCompilerPathFault } from '@rattlebell/archive/rules';
import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';

import { isCrateSourceFolderPath, isCrateSourcePath } from '../resolve/workspace-plan.ts';
import { attemptFileSystemCall, attemptFileSystemCallTolerating, createFolder } from './file-system.ts';

const copyCrateSourceFile = async (params: {
  sourcePath: string;
  targetPath: string;
}): Promise<BellResult<null>> =>
{
  const created = await createFolder({ folderPath: dirname(params.targetPath) });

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

const buildSourcePathError = (params: {
  packageFolderPath: string;
  relativePath: string;
  fault: string;
}): BellError =>
{
  const quotedPath = JSON.stringify(params.relativePath);

  return {
    code: 'check-path-unsupported',
    message: `The source ${quotedPath} of the crate in ${params.packageFolderPath} is refused: ${params.fault}.`,
    fix:
      'Rename the file or the folder; for a package installed from a registry, ask its owner for a version without that name. Then run the command again.',
  };
};

// relativeFolderPath is null for the folder of the package itself.
const copyCrateSourceFolder = async (params: {
  packageFolderPath: string;
  workspaceCrateFolderPath: string;
  relativeFolderPath: string | null;
}): Promise<BellResult<string[]>> =>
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

  const copiedPaths: string[] = [];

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

      copiedPaths.push(...copied.value);
    }

    // A dirent reads the entry itself, so a symbolic link is neither a file nor a folder here and is never followed.
    if (entry.isFile() && isCrateSourcePath(relativePath))
    {
      const pathFault = findCompilerPathFault(relativePath);

      if (pathFault !== null)
      {
        return {
          success: false,
          error: buildSourcePathError({
            packageFolderPath: params.packageFolderPath,
            relativePath: relativePath,
            fault: pathFault,
          }),
        };
      }

      const copied = await copyCrateSourceFile({
        sourcePath: join(params.packageFolderPath, relativePath),
        targetPath: join(params.workspaceCrateFolderPath, relativePath),
      });

      if (!copied.success)
      {
        return copied;
      }

      copiedPaths.push(relativePath);
    }
  }

  return { success: true, value: copiedPaths };
};

// Copies each regular file of the package that the rules of Rattle read into the folder of its crate in the workspace;
// a link, a build file, and every other file stay out. Fails at the first such file whose path the compiler cannot
// take. Answers the copied paths, relative to the package and in the order of their code units.
export const copyCrateSources = async (params: CrateSourceCopy): Promise<BellResult<string[]>> =>
{
  const copiedPaths = await copyCrateSourceFolder({
    packageFolderPath: params.packageFolderPath,
    workspaceCrateFolderPath: params.workspaceCrateFolderPath,
    relativeFolderPath: null,
  });

  if (!copiedPaths.success)
  {
    return copiedPaths;
  }

  return { success: true, value: copiedPaths.value.toSorted(compareCodeUnits) };
};

// The first entry on the way to a source of a package that is a link, relative to the package; null when none is. No
// workspace takes a link or what it leads to.
export const findLinkedSourcePath = async (
  packageFolderPath: string,
  sourcePath: string,
): Promise<BellResult<string | null>> =>
{
  const segments = sourcePath.split('/');
  const entryPaths = segments.map((_, i) => segments.slice(0, i + 1).join('/'));

  for (const entryPath of entryPaths)
  {
    const path = join(packageFolderPath, entryPath);
    const stats = await attemptFileSystemCallTolerating({
      action: 'read',
      path: path,
      toleratedSystemCodes: ['ENOENT', 'ENOTDIR'],
      call: () => lstat(path),
    });

    if (!stats.success)
    {
      return stats;
    }

    if (stats.value?.isSymbolicLink() === true)
    {
      return { success: true, value: entryPath };
    }
  }

  return { success: true, value: null };
};
