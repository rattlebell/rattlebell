import type { Dirent, Stats } from 'node:fs';

import { randomUUID } from 'node:crypto';
import {
  chmod,
  chown,
  constants,
  copyFile,
  link,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
  stat,
  statfs,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep, win32 } from 'node:path';

import type { BellError, BellResult } from '@rattlebell/contract/errors';
import { attemptSystemCall, isSystemError, tolerateSystemCodes } from '@rattlebell/contract/system-call';

import { buildFileSystemError } from './file-system-error.ts';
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

  return {
    success: false,
    error: buildFileSystemError({
      action: params.action,
      path: params.path,
      systemCode: outcome.error.code,
    }),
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

type FoundInFolder<T> = {
  // Absolute.
  folderPath: string;
  value: T;
};

// Asks the start folder, then each folder above it up to the root of the disk, and answers the first value one gives;
// null where none does.
export const findInNearestFolder = async <T>(
  startFolderPath: string,
  loadInFolder: (folderPath: string) => Promise<T | null>,
): Promise<FoundInFolder<T> | null> =>
{
  let folderPath = resolve(startFolderPath);

  for (;;)
  {
    const value = await loadInFolder(folderPath);

    if (value !== null)
    {
      return { folderPath: folderPath, value: value };
    }

    const parentFolderPath = dirname(folderPath);

    if (parentFolderPath === folderPath)
    {
      return null;
    }

    folderPath = parentFolderPath;
  }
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

const OTHER_USERS_MODE_BITS = 0o077;

// Closes the folder to every user but its owner, and creates it closed where it is missing. Windows closes the folder of
// a user by its access list, which no mode changes.
const closeFolder = async (folderPath: string): Promise<BellResult<null>> =>
{
  const created = await createFolder({ folderPath: folderPath, mode: 0o700 });

  if (!created.success || process.platform === 'win32')
  {
    return created;
  }

  const closed = await attemptFileSystemCall({
    action: 'close to other users the folder',
    path: folderPath,
    call: async () =>
    {
      const { mode } = await stat(folderPath);

      // A file system that gives every file one fixed mode refuses even a change to the mode that stands.
      if ((mode & OTHER_USERS_MODE_BITS) !== 0)
      {
        await chmod(folderPath, 0o700);
      }

      return null;
    },
  });

  if (closed.success)
  {
    return closed;
  }

  return {
    success: false,
    error: {
      ...closed.error,
      fix:
        'bell writes a package that may be private only into a folder no other user can open. Give the folder the message names to your user, or set RATTLEBELL_HOME to a folder of your own, then run the same bell command again.',
    },
  };
};

// Closes the folder to other users before content that can be private goes into it. Otherwise it takes no step, so no
// mode of the folder changes and none is created.
export const closeFolderIfCanBePrivate = async (params: {
  folderPath: string;
  canBePrivate: boolean;
}): Promise<BellResult<null>> =>
{
  if (!params.canBePrivate)
  {
    return { success: true, value: null };
  }

  return closeFolder(params.folderPath);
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

// Writes the content whole into a temporary file and lets the placing step bring it to the target, so a crash or a full
// disk while it is written leaves the target as it was. The temporary file is deleted afterwards, also after a failure.
const writeFileThroughTemporaryFile = async <T>(params: {
  filePath: string;
  content: string | Uint8Array;
  fileMode: number;
  placeTemporaryFile: (temporaryFilePath: string) => Promise<T>;
}): Promise<BellResult<T>> =>
{
  // Beside the target, so on its file system, and with a dot name, which no listing of sources looks into.
  const temporaryFolderPath = await attemptFileSystemCall({
    action: 'write',
    path: params.filePath,
    call: () => mkdtemp(join(dirname(params.filePath), '.bell-')),
  });

  if (!temporaryFolderPath.success)
  {
    return temporaryFolderPath;
  }

  const temporaryFilePath = join(temporaryFolderPath.value, basename(params.filePath));
  const written = await attemptFileSystemCall({
    action: 'write',
    path: params.filePath,
    call: async () =>
    {
      await writeFile(temporaryFilePath, params.content, { mode: params.fileMode });

      return params.placeTemporaryFile(temporaryFilePath);
    },
  });

  // Without deleteFolder, whose chmod a mount with one fixed owner refuses. One that stays changes no answer.
  await attemptFileSystemCall({
    action: 'delete the folder',
    path: temporaryFolderPath.value,
    call: () => rm(temporaryFolderPath.value, { recursive: true, force: true }),
  });

  return written;
};

// A rename replaces the target in one step, so a crash never leaves half of it.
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

type FileAttributes = Pick<Stats, 'mode' | 'uid' | 'gid' | 'nlink'>;

// The system refuses the owner, the group, or the mode: to a user without the right, and, in a container that maps the
// users, an owner it does not map.
const ATTRIBUTE_REFUSAL_CODES = ['EPERM', 'EINVAL'];

// False where the system refuses one of them. One that is right already is not set, because a mount that gives every file
// one fixed owner refuses even that.
const copyFileAttributes = async (filePath: string, attributes: FileAttributes): Promise<boolean> =>
{
  const { mode, uid, gid } = await lstat(filePath);
  const isOwnerDifferent = uid !== attributes.uid || gid !== attributes.gid;

  const copied = await tolerateSystemCodes(ATTRIBUTE_REFUSAL_CODES, async () =>
  {
    if (isOwnerDifferent)
    {
      await chown(filePath, attributes.uid, attributes.gid);
    }

    // Also after a change of the owner, which takes the setuid and setgid bits.
    if (isOwnerDifferent || mode !== attributes.mode)
    {
      await chmod(filePath, attributes.mode);
    }

    return true;
  });

  return copied ?? false;
};

// Neither creates a file nor follows a link, should the file have gone or become one meanwhile.
const IN_PLACE_WRITE_FLAGS = constants.O_WRONLY | constants.O_NOFOLLOW;

const writeFileInPlace = async (filePath: string, content: string | Uint8Array): Promise<void> =>
{
  const file = await open(filePath, IN_PLACE_WRITE_FLAGS);

  try
  {
    // Not through O_TRUNC, which Windows refuses with EINVAL in an open that may not create the file.
    await file.truncate();
    await writeFile(file, content);
  }
  finally
  {
    await file.close();
  }
};

// For a file of the user, which keeps its mode, owner, group, and hard links. It is replaced whole where a new file can
// have all of them, else written in place. The temporary file then only proves that the disk has room for the content,
// so a full disk fails before the write in place empties the file.
export const replaceFileKeepingAttributes = async (params: {
  filePath: string;
  content: string | Uint8Array;
  // Of the file as it stands.
  stats: FileAttributes;
}): Promise<BellResult<null>> =>
{
  return writeFileThroughTemporaryFile({
    filePath: params.filePath,
    content: params.content,
    fileMode: DEFAULT_FILE_MODE,
    placeTemporaryFile: async (temporaryFilePath) =>
    {
      if (params.stats.nlink === 1 && await copyFileAttributes(temporaryFilePath, params.stats))
      {
        await rename(temporaryFilePath, params.filePath);
      }
      else
      {
        // First, because the content needs the room this one takes.
        await rm(temporaryFilePath);
        await writeFileInPlace(params.filePath, params.content);
      }

      return null;
    },
  });
};

// Links the source to the target, or copies it where the file system does not hard link: EXDEV across file systems,
// EPERM where hard links are protected, and ENOTSUP or EOPNOTSUPP where they are unsupported, as on FAT and exFAT.
// An existing target fails with EEXIST, from the link and from the copy alike.
const createFileByLinkOrCopy = async (params: {
  sourcePath: string;
  targetPath: string;
}): Promise<void> =>
{
  try
  {
    await link(params.sourcePath, params.targetPath);
  }
  catch (e)
  {
    if (!['EXDEV', 'EPERM', 'ENOTSUP', 'EOPNOTSUPP'].includes(getSystemErrorCode(e)))
    {
      throw e;
    }

    await copyFile(params.sourcePath, params.targetPath, constants.COPYFILE_EXCL);
  }
};

// A link or a copy fails with EEXIST when the target exists, so no file of another writer is ever replaced. A crash
// during a copy can leave part of the file at the path, and a later call answers exists for it.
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
        await createFileByLinkOrCopy({ sourcePath: temporaryFilePath, targetPath: params.filePath });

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

// Nothing stands at the path: an entry on its way is missing, a file stands where a folder should be, or a name on it is
// longer than the file system takes.
export const ABSENT_SYSTEM_CODES = ['ENOENT', 'ENOTDIR', 'ENAMETOOLONG'];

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
    call: () => tolerateSystemCodes(params.toleratedSystemCodes, params.call),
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

// A hard link shares the bytes of the source; a file system that does not hard link gets a copy with the mode of the
// source, which a crash can leave half done.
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
      await createFileByLinkOrCopy({ sourcePath: params.sourcePath, targetPath: params.targetPath });

      return null;
    },
  });
};

// Windows answers the target of a junction with a backslash at its end, which belongs to a root alone, of a drive or of a
// share.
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

const renameLink = async (temporaryLinkPath: string, linkPath: string): Promise<BellResult<null>> =>
{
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

// Windows refuses a rename onto a junction, so the entry goes first, and a crash before the rename leaves no link until
// the same command runs again. Another process may save its link in between; one to the same target counts as moved.
const replaceWindowsLink = async (params: {
  temporaryLinkPath: string;
  linkPath: string;
  targetPath: string;
}): Promise<BellResult<null>> =>
{
  const deleted = await deleteEntry({ action: 'delete the link', path: params.linkPath });
  const moved = deleted.success ? await renameLink(params.temporaryLinkPath, params.linkPath) : deleted;

  if (moved.success)
  {
    return moved;
  }

  const currentTarget = await loadLinkTarget(params.linkPath);

  if (!currentTarget.success || currentTarget.value !== params.targetPath)
  {
    return moved;
  }

  await deleteLeftoverFile(params.temporaryLinkPath);

  return { success: true, value: null };
};

// A link another process saves between the deletion and the rename fails the rename, and the next attempt deletes it too.
// Windows answers that with the code of a refused right, so every failure is tried again. One that lasts leaves no link.
const WINDOWS_LINK_MAX_ATTEMPTS = 10;

// Puts the link in the place of a link or a file, which a rename does in one step everywhere but on Windows.
const moveLinkIntoPlace = async (params: {
  temporaryLinkPath: string;
  linkPath: string;
  targetPath: string;
}): Promise<BellResult<null>> =>
{
  if (process.platform !== 'win32')
  {
    return renameLink(params.temporaryLinkPath, params.linkPath);
  }

  let moved = await replaceWindowsLink(params);

  for (let attempt = 2; !moved.success && attempt <= WINDOWS_LINK_MAX_ATTEMPTS; attempt++)
  {
    moved = await replaceWindowsLink(params);
  }

  return moved;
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
    // On Windows a junction, which needs no privilege and leads to a folder alone. The link of a kept command leads to a
    // program file, but Windows runs a published program in Docker alone, so bell saves none there. Elsewhere the type is
    // ignored.
    call: () => symlink(params.targetPath, temporaryLinkPath, 'junction'),
  });

  if (!linked.success)
  {
    return linked;
  }

  const moved = await moveLinkIntoPlace({
    temporaryLinkPath: temporaryLinkPath,
    linkPath: params.linkPath,
    targetPath: params.targetPath,
  });

  if (!moved.success)
  {
    await deleteLeftoverFile(temporaryLinkPath);

    return moved;
  }

  return { success: true, value: 'saved' };
};
