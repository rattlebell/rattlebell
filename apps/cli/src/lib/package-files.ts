import { lstat } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import type { BellResult } from '@rattlebell/contract/errors';

import { ABSENT_SYSTEM_CODES, attemptFileSystemCallTolerating, createFileWhole, createFolder } from './file-system.ts';

// The first entry on the way to a source of a package that is a link, relative to the package; null when none is. The
// proof system takes neither a link nor what it leads to.
export const findLinkedSourcePath = async (
  packageFolderPath: string,
  sourcePath: string,
): Promise<BellResult<string | null>> =>
{
  let entryPath = '';

  for (const segment of sourcePath.split('/'))
  {
    entryPath = entryPath === '' ? segment : `${entryPath}/${segment}`;

    const path = join(packageFolderPath, entryPath);
    const stats = await attemptFileSystemCallTolerating({
      action: 'read',
      path: path,
      toleratedSystemCodes: ABSENT_SYSTEM_CODES,
      call: () => lstat(path),
    });

    if (!stats.success)
    {
      return stats;
    }

    // Nothing stands below a missing entry, so a path of very many segments costs one read and not one for each.
    if (stats.value === null)
    {
      return { success: true, value: null };
    }

    if (stats.value.isSymbolicLink())
    {
      return { success: true, value: entryPath };
    }
  }

  return { success: true, value: null };
};

type CreatedPackageFileCreated = {
  kind: 'created';
};

type CreatedPackageFileExists = {
  kind: 'exists';
};

type CreatedPackageFileLinked = {
  kind: 'linked';
  // The entry on the way to the file that is a link, relative to the package.
  linkedPath: string;
};

type CreatedPackageFile = CreatedPackageFileCreated | CreatedPackageFileExists | CreatedPackageFileLinked;

// Replaces nothing that stands at the path, and writes nothing through a link, which could lead out of the package.
export const createPackageFile = async (params: {
  packageFolderPath: string;
  // Relative to the package, with forward slashes.
  path: string;
  content: string;
}): Promise<BellResult<CreatedPackageFile>> =>
{
  const linkedPath = await findLinkedSourcePath(params.packageFolderPath, params.path);

  if (!linkedPath.success)
  {
    return linkedPath;
  }

  if (linkedPath.value !== null)
  {
    return { success: true, value: { kind: 'linked', linkedPath: linkedPath.value } };
  }

  const filePath = join(params.packageFolderPath, params.path);
  const folder = await createFolder({ folderPath: dirname(filePath) });

  if (!folder.success)
  {
    return folder;
  }

  const file = await createFileWhole({ filePath: filePath, content: params.content });

  return file.success ? { success: true, value: { kind: file.value } } : file;
};
