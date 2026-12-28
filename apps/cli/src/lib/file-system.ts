import type { Dirent, Stats } from 'node:fs';

import { randomUUID } from 'node:crypto';
import {
  chmod,
  constants,
  copyFile,
  link,
  lstat,
  mkdir,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
  statfs,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, join, relative, sep, win32 } from 'node:path';

import type { BellError, BellResult } from '@rattlebell/contract/errors';
import { attemptSystemCall, isSystemError } from '@rattlebell/contract/system-call';

import { formatByteSize } from './format-byte-size.ts';

// Every failure of node:fs carries the code of the system; an error without one is a bug and stays thrown.
export const getSystemErrorCode = (error: unknown): string =>
{
  if (isSystemError(error))
  {
    return error.code;
  }

  throw error;
};

export const attemptFileSystemCall = async <T>(params: {
  action: string;
  path: string;
  call: () => Promise<T>;
}): Promise<BellResult<T>> =>
{
  const outcome = await attemptSystemCall(params.call);

  if (outcome.success)
  {
    return outcome;
  }

  const systemCode = outcome.error.code;

  return {
    success: false,
    error: {
      code: 'file-system-failed',
      message: `rattlebell could not ${params.action} ${params.path}: the file system answered ${systemCode}.`,
      fix:
        `Find why the file system answered ${systemCode} when rattlebell tried to ${params.action} ${params.path}, such as missing permissions, a full disk, or a read-only volume. Fix that cause, then run the same bell command again.`,
    },
  };
};

export const loadRealPath = async (path: string): Promise<BellResult<string>> =>
{
  return attemptFileSystemCall({
    action: 'resolve the path',
    path: path,
    call: () => realpath(path),
  });
};

// Creates the missing parents too, each with the mode; a folder that stands counts as created and keeps its mode.
export const createFolder = async (params: {
  folderPath: string;
  mode?: number;
}): Promise<BellResult<null>> =>
{
  return attemptFileSystemCall({
    action: 'create the folder',
    path: params.folderPath,
    call: async () =>
    {
      await mkdir(params.folderPath, { recursive: true, mode: params.mode });

      return null;
    },
  });
};

// Creates the folder bell keeps in a project, such as .rattlebell/crates, one step below the project at a time, and
// refuses a link or a file in the place of a step. A project comes from a clone as often as from its owner, and a link
// there would lead every write and every deletion of bell out of the project.
export const createProjectFolder = async (params: {
  projectFolderPath: string;
  // Below the project.
  folderPath: string;
}): Promise<BellResult<null>> =>
{
  let stepPath = params.projectFolderPath;

  for (const stepName of relative(params.projectFolderPath, params.folderPath).split(sep))
  {
    stepPath = join(stepPath, stepName);

    const currentStepPath = stepPath;
    const stats = await attemptFileSystemCall({
      action: 'create the folder',
      path: currentStepPath,
      call: async () =>
      {
        // A folder that stands counts as created; lstat then says what stands there.
        await mkdir(currentStepPath).catch((e: unknown) =>
        {
          if (getSystemErrorCode(e) !== 'EEXIST')
          {
            throw e;
          }
        });

        return lstat(currentStepPath);
      },
    });

    if (!stats.success)
    {
      return stats;
    }

    if (!stats.value.isDirectory())
    {
      const entryText = stats.value.isSymbolicLink() ? 'link' : 'file';

      return {
        success: false,
        error: {
          code: 'project-folder-linked',
          message:
            `A ${entryText} stands at ${currentStepPath}, where rattlebell keeps a folder of its own, and rattlebell writes and deletes through no ${entryText} of a project.`,
          fix:
            `Delete the ${entryText} ${currentStepPath} itself, not what it leads to, then run the same bell command again. If the project is a clone you did not write, look first at what else it holds under .rattlebell/.`,
        },
      };
    }
  }

  return { success: true, value: null };
};

// The mode node gives a new file; the umask of the process narrows it.
const DEFAULT_FILE_MODE = 0o666;

// For a cleanup behind an answer that stands already: a file the file system does not delete stays, and only an error
// without a system code is thrown.
export const deleteLeftoverFile = async (filePath: string): Promise<void> =>
{
  await attemptFileSystemCall({
    action: 'delete',
    path: filePath,
    call: () => rm(filePath, { force: true }),
  });
};

// Writes the content into a temporary file beside the target and lets the placing step move it there, so a crash never
// leaves half of the target. The temporary file is deleted afterwards as a leftover, also after a failed write.
const writeFileThroughTemporaryFile = async <T>(params: {
  filePath: string;
  content: string | Uint8Array;
  fileMode: number;
  placeTemporaryFile: (temporaryFilePath: string) => Promise<T>;
}): Promise<BellResult<T>> =>
{
  const temporaryFilePath = `${params.filePath}.${randomUUID()}.tmp`;

  const written = await attemptFileSystemCall({
    action: 'write',
    path: params.filePath,
    call: async () =>
    {
      await writeFile(temporaryFilePath, params.content, { mode: params.fileMode });

      return params.placeTemporaryFile(temporaryFilePath);
    },
  });

  await deleteLeftoverFile(temporaryFilePath);

  return written;
};

export const replaceFileWhole = async (params: {
  filePath: string;
  content: string | Uint8Array;
  fileMode?: number;
}): Promise<BellResult<null>> =>
{
  return writeFileThroughTemporaryFile({
    filePath: params.filePath,
    content: params.content,
    fileMode: params.fileMode ?? DEFAULT_FILE_MODE,
    placeTemporaryFile: async (temporaryFilePath) =>
    {
      await rename(temporaryFilePath, params.filePath);

      return null;
    },
  });
};

// A hard link fails with EEXIST in one step when the target exists, so no file of another writer is ever replaced.
export const createFileWhole = async (params: {
  filePath: string;
  content: string | Uint8Array;
}): Promise<BellResult<'created' | 'exists'>> =>
{
  return writeFileThroughTemporaryFile({
    filePath: params.filePath,
    content: params.content,
    fileMode: DEFAULT_FILE_MODE,
    placeTemporaryFile: async (temporaryFilePath): Promise<'created' | 'exists'> =>
    {
      try
      {
        await link(temporaryFilePath, params.filePath);

        return 'created';
      }
      catch (e)
      {
        if (getSystemErrorCode(e) === 'EEXIST')
        {
          return 'exists';
        }

        throw e;
      }
    },
  });
};

// Nothing stands at the path: an entry on its way is missing, or a file stands where a folder should be.
export const ABSENT_SYSTEM_CODES = ['ENOENT', 'ENOTDIR'];

// Answers null when the file system answers one of the tolerated codes, such as ENOENT for an entry already gone.
export const attemptFileSystemCallTolerating = async <T>(params: {
  action: string;
  path: string;
  toleratedSystemCodes: string[];
  call: () => Promise<T>;
}): Promise<BellResult<T | null>> =>
{
  return attemptFileSystemCall({
    action: params.action,
    path: params.path,
    call: async () =>
    {
      try
      {
        return await params.call();
      }
      catch (e)
      {
        if (params.toleratedSystemCodes.includes(getSystemErrorCode(e)))
        {
          return null;
        }

        throw e;
      }
    },
  });
};

export type FolderEntry = {
  name: string;
  path: string;
  // Of the entry itself: a link is not followed.
  stats: Stats;
};

// Visits what stands directly in the folder, one entry after the other, and answers the first failure without a visit of
// the rest.
export const visitFolderEntries = async (
  folderPath: string,
  visitEntry: (entry: FolderEntry) => Promise<BellResult<null>>,
): Promise<BellResult<null>> =>
{
  const names = await attemptFileSystemCall({
    action: 'list the folder',
    path: folderPath,
    call: () => readdir(folderPath),
  });

  if (!names.success)
  {
    return names;
  }

  for (const name of names.value)
  {
    const entryPath = join(folderPath, name);
    const stats = await attemptFileSystemCall({
      action: 'read the type of',
      path: entryPath,
      call: () => lstat(entryPath),
    });

    if (!stats.success)
    {
      return stats;
    }

    const visited = await visitEntry({ name: name, path: entryPath, stats: stats.value });

    if (!visited.success)
    {
      return visited;
    }
  }

  return { success: true, value: null };
};

// Gives the folder and each folder in it the write right. A missing entry, one that another process deletes meanwhile, a
// file, and a link are no folder and stay as they are.
const restoreFolderWriteRights = async (folderPath: string): Promise<void> =>
{
  try
  {
    const stats = await lstat(folderPath);

    if (!stats.isDirectory())
    {
      return;
    }

    await chmod(folderPath, stats.mode | 0o700);

    for (const entry of await readdir(folderPath, { withFileTypes: true }))
    {
      if (entry.isDirectory())
      {
        await restoreFolderWriteRights(join(folderPath, entry.name));
      }
    }
  }
  catch (e)
  {
    if (getSystemErrorCode(e) !== 'ENOENT')
    {
      throw e;
    }
  }
};

// Removing an entry needs the write right of its folder, which the store takes from every folder it fills.
export const deleteFolderTree = async (folderPath: string): Promise<void> =>
{
  await restoreFolderWriteRights(folderPath);

  await rm(folderPath, { recursive: true, force: true });
};

// As deleteFolderTree; a missing folder counts as deleted.
export const deleteFolder = async (folderPath: string): Promise<BellResult<null>> =>
{
  return attemptFileSystemCall({
    action: 'delete the folder',
    path: folderPath,
    call: async () =>
    {
      await deleteFolderTree(folderPath);

      return null;
    },
  });
};

// The bytes a process without the rights of root may still write on the file system of the folder.
export const loadFreeDiskBytes = async (folderPath: string): Promise<BellResult<number>> =>
{
  return attemptFileSystemCall({
    action: 'read the free space of',
    path: folderPath,
    call: async () =>
    {
      const stats = await statfs(folderPath);

      return stats.bavail * stats.bsize;
    },
  });
};

export type FreeDiskBytesLoader = (folderPath: string) => Promise<BellResult<number>>;

// The error for a file system without room for the content, or null.
export const validateFreeDiskBytes = async (params: {
  // loadFreeDiskBytes, which a spec replaces, since it cannot fill a disk.
  loadFreeDiskBytes: FreeDiskBytesLoader;
  // Below RATTLEBELL_HOME, which the fix names.
  folderPath: string;
  neededBytes: number;
  contentLabel: string;
}): Promise<BellError | null> =>
{
  const freeBytes = await params.loadFreeDiskBytes(params.folderPath);

  if (!freeBytes.success)
  {
    return freeBytes.error;
  }

  if (freeBytes.value >= params.neededBytes)
  {
    return null;
  }

  return {
    code: 'disk-space-insufficient',
    message: `rattlebell needs ${
      formatByteSize(params.neededBytes)
    } free in ${params.folderPath} for ${params.contentLabel}, but its file system has ${
      formatByteSize(freeBytes.value)
    } free.`,
    fix: `Free at least ${
      formatByteSize(params.neededBytes - freeBytes.value)
    } more on the file system of ${params.folderPath}, or set RATTLEBELL_HOME to a folder on a disk with room, then run the same command again.`,
  };
};

// A hard link shares the bytes of the source; a file system that refuses one, across file systems (EXDEV) or where
// hard links are protected (EPERM), gets a copy with the mode of the source.
export const linkFileOrCopy = async (params: {
  sourcePath: string;
  targetPath: string;
}): Promise<BellResult<null>> =>
{
  return attemptFileSystemCall({
    action: `link or copy ${params.sourcePath} to`,
    path: params.targetPath,
    call: async () =>
    {
      try
      {
        await link(params.sourcePath, params.targetPath);
      }
      catch (e)
      {
        if (!['EXDEV', 'EPERM'].includes(getSystemErrorCode(e)))
        {
          throw e;
        }

        await copyFile(params.sourcePath, params.targetPath, constants.COPYFILE_EXCL);
      }

      return null;
    },
  });
};

// Windows answers the target of a junction with a backslash at its end, which belongs to the root of a drive alone.
export const trimWindowsLinkTarget = (target: string): string =>
{
  return target.endsWith('\\') && target !== win32.parse(target).root ? target.slice(0, -1) : target;
};

// The target as the link was given it; null for a missing entry (ENOENT) and for one that is no link (EINVAL).
export const loadLinkTarget = async (path: string): Promise<BellResult<string | null>> =>
{
  return attemptFileSystemCallTolerating({
    action: 'read the link',
    path: path,
    toleratedSystemCodes: ['ENOENT', 'EINVAL'],
    call: async () =>
    {
      const target = await readlink(path);

      return process.platform === 'win32' ? trimWindowsLinkTarget(target) : target;
    },
  });
};

// Empty for a missing folder.
export const listFolderEntries = async (folderPath: string): Promise<BellResult<Dirent[]>> =>
{
  const entries = await attemptFileSystemCallTolerating({
    action: 'list the folder',
    path: folderPath,
    toleratedSystemCodes: ['ENOENT'],
    call: () => readdir(folderPath, { withFileTypes: true }),
  });

  return entries.success ? { success: true, value: entries.value ?? [] } : entries;
};

// Of the entry itself: a link is not followed. Null for a missing entry.
export const loadEntryStats = async (path: string): Promise<BellResult<Stats | null>> =>
{
  return attemptFileSystemCallTolerating({
    action: 'read the type of',
    path: path,
    toleratedSystemCodes: ['ENOENT'],
    call: () => lstat(path),
  });
};

// Deletes a file or a link, never a folder; a missing entry counts as deleted.
export const deleteEntry = async (params: {
  action: string;
  path: string;
}): Promise<BellResult<null>> =>
{
  return attemptFileSystemCallTolerating({
    action: params.action,
    path: params.path,
    toleratedSystemCodes: ['ENOENT'],
    call: async () =>
    {
      await unlink(params.path);

      return null;
    },
  });
};

// Puts the link in the place of a link or a file. A rename does so in one step, but Windows refuses one onto a junction,
// so there the entry goes first, and a crash before the rename leaves no link until the same command runs again.
const moveLinkIntoPlace = async (temporaryLinkPath: string, linkPath: string): Promise<BellResult<null>> =>
{
  if (process.platform === 'win32')
  {
    const deleted = await deleteEntry({ action: 'delete the link', path: linkPath });

    if (!deleted.success)
    {
      return deleted;
    }
  }

  return attemptFileSystemCall({
    action: `move the link ${temporaryLinkPath} to`,
    path: linkPath,
    call: async () =>
    {
      await rename(temporaryLinkPath, linkPath);

      return null;
    },
  });
};

// Makes the place hold a link to the target, and leaves a link that does so already untouched. An interrupted call may
// leave its temporary link behind, whose name starts with a dot.
export const saveLink = async (params: {
  linkPath: string;
  // Absolute, which a junction needs.
  targetPath: string;
}): Promise<BellResult<'unchanged' | 'saved'>> =>
{
  const currentTarget = await loadLinkTarget(params.linkPath);

  if (!currentTarget.success)
  {
    return currentTarget;
  }

  if (currentTarget.value === params.targetPath)
  {
    return { success: true, value: 'unchanged' };
  }

  const temporaryLinkPath = join(dirname(params.linkPath), `.${basename(params.linkPath)}.${randomUUID()}`);
  const linked = await attemptFileSystemCall({
    action: 'create the link',
    path: temporaryLinkPath,
    // A junction on Windows needs no privilege, and leads to a folder alone, as every link bell saves there does;
    // elsewhere the type is ignored.
    call: () => symlink(params.targetPath, temporaryLinkPath, 'junction'),
  });

  if (!linked.success)
  {
    return linked;
  }

  const moved = await moveLinkIntoPlace(temporaryLinkPath, params.linkPath);

  if (!moved.success)
  {
    await deleteLeftoverFile(temporaryLinkPath);

    return moved;
  }

  return { success: true, value: 'saved' };
};
