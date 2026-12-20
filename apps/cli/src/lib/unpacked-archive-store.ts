import type { Readable } from 'node:stream';

import { chmod, lstat, mkdir, mkdtemp, readdir, rename, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import type { BellResult } from '@rattlebell/contract/errors';
import type { Integrity } from '@rattlebell/contract/versions';

import type { ArchiveRules } from '@rattlebell/archive/rules';

import { unpackArchive } from '@rattlebell/archive/unpack';

import { attemptFileSystemCall, deleteFolderTree } from './file-system.ts';

// The read side of a global store, one read-only folder per key, shared by every project of the user.
export type StoreFolders<TKey> = {
  rootFolderPath: string;
  has: (key: TKey) => Promise<boolean>;
  getFolderPath: (key: TKey) => string;
};

// A global store of unpacked archives.
export type UnpackedArchiveStore<TKey> = StoreFolders<TKey> & {
  // Unpacks the archive into the store after its integrity holds; the folder of the key appears whole or not at all.
  // Consumes the archive stream whatever it answers: a stream it does not read, it destroys.
  add: (params: {
    key: TKey;
    archive: Readable;
    expectedIntegrity: Integrity;
    // The size of the archive the registry lists; null where the caller knows none, such as from a lockfile.
    expectedSizeBytes: number | null;
  }) => Promise<BellResult<{ folderPath: string; }>>;
};

const UNPACK_FOLDER_PREFIX = '.unpack-';

const removeEntryWriteRights = async (entryPath: string, mode: number): Promise<BellResult<null>> =>
{
  return attemptFileSystemCall({
    action: 'remove the write rights of',
    path: entryPath,
    call: async () =>
    {
      await chmod(entryPath, mode & ~0o222);

      return null;
    },
  });
};

const removeTreeWriteRights = async (entryPath: string): Promise<BellResult<null>> =>
{
  const stats = await attemptFileSystemCall({
    action: 'read the type of',
    path: entryPath,
    call: () => lstat(entryPath),
  });

  if (!stats.success)
  {
    return stats;
  }

  // chmod would follow a link out of the store; the rules of an archive refuse links anyway.
  if (stats.value.isSymbolicLink())
  {
    return { success: true, value: null };
  }

  if (stats.value.isDirectory())
  {
    const contentRemoved = await removeFolderContentWriteRights(entryPath);

    if (!contentRemoved.success)
    {
      return contentRemoved;
    }
  }

  return removeEntryWriteRights(entryPath, stats.value.mode);
};

const removeFolderContentWriteRights = async (folderPath: string): Promise<BellResult<null>> =>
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
    const removed = await removeTreeWriteRights(join(folderPath, name));

    if (!removed.success)
    {
      return removed;
    }
  }

  return { success: true, value: null };
};

const deleteUnpackFolderQuietly = async (unpackFolderPath: string): Promise<void> =>
{
  try
  {
    await deleteFolderTree(unpackFolderPath);
  }
  catch
  {
    // A leftover .unpack- folder never stands at the place of a key, so it harms nothing.
  }
};

export const createStoreFolders = <TKey>(params: {
  rootFolderPath: string;
  // The folder of a key relative to the root; distinct keys map to distinct folders that hold no other key.
  toRelativeFolderPath: (key: TKey) => string;
}): StoreFolders<TKey> =>
{
  const getFolderPath = (key: TKey): string =>
  {
    return join(params.rootFolderPath, params.toRelativeFolderPath(key));
  };

  // A folder reaches the place of a key only by the rename of a whole one, so presence is wholeness.
  const has = async (key: TKey): Promise<boolean> =>
  {
    const folderPath = getFolderPath(key);
    const stats = await attemptFileSystemCall({
      action: 'read the folder',
      path: folderPath,
      call: () => stat(folderPath),
    });

    // A failed stat counts as absent, so an add meets its cause and answers it as an error.
    return stats.success && stats.value.isDirectory();
  };

  return { rootFolderPath: params.rootFolderPath, has: has, getFolderPath: getFolderPath };
};

export const createUnpackedArchiveStore = <TKey>(params: {
  rootFolderPath: string;
  rules: ArchiveRules;
  // The folder of a key relative to the root; distinct keys map to distinct folders that hold no other key.
  toRelativeFolderPath: (key: TKey) => string;
}): UnpackedArchiveStore<TKey> =>
{
  const folders = createStoreFolders({
    rootFolderPath: params.rootFolderPath,
    toRelativeFolderPath: params.toRelativeFolderPath,
  });
  const getFolderPath = folders.getFolderPath;
  const has = folders.has;

  const moveUnpackedArchiveIntoPlace = async (addition: {
    key: TKey;
    archive: Readable;
    expectedIntegrity: Integrity;
    unpackFolderPath: string;
  }): Promise<BellResult<{ folderPath: string; }>> =>
  {
    const unpacked = await unpackArchive({
      stream: addition.archive,
      targetFolderPath: addition.unpackFolderPath,
      expectedIntegrity: addition.expectedIntegrity,
      rules: params.rules,
    });

    if (!unpacked.success)
    {
      return unpacked;
    }

    // macOS refuses to rename a folder the caller cannot write, so the folder itself keeps its write rights until
    // it stands at the place of the key.
    const contentRemoved = await removeFolderContentWriteRights(addition.unpackFolderPath);

    if (!contentRemoved.success)
    {
      return contentRemoved;
    }

    const folderPath = getFolderPath(addition.key);
    const renamed = await attemptFileSystemCall({
      action: `move the unpacked archive ${addition.unpackFolderPath} to`,
      path: folderPath,
      call: () => rename(addition.unpackFolderPath, folderPath),
    });

    if (!renamed.success)
    {
      // A concurrent add renamed its folder first, and every folder at that place is whole.
      return (await has(addition.key)) ? { success: true, value: { folderPath: folderPath } } : renamed;
    }

    // The folder stands whole in place already, so a failure here answers the error and undoes nothing.
    const folderStats = await attemptFileSystemCall({
      action: 'read the rights of',
      path: folderPath,
      call: () => lstat(folderPath),
    });

    if (!folderStats.success)
    {
      return folderStats;
    }

    const folderRemoved = await removeEntryWriteRights(folderPath, folderStats.value.mode);

    if (!folderRemoved.success)
    {
      return folderRemoved;
    }

    return { success: true, value: { folderPath: folderPath } };
  };

  const addArchive = async (addition: {
    key: TKey;
    archive: Readable;
    expectedIntegrity: Integrity;
  }): Promise<BellResult<{ folderPath: string; }>> =>
  {
    if (await has(addition.key))
    {
      return { success: true, value: { folderPath: getFolderPath(addition.key) } };
    }

    const parentFolderPath = dirname(getFolderPath(addition.key));
    const created = await attemptFileSystemCall({
      action: 'create the folder',
      path: parentFolderPath,
      call: () => mkdir(parentFolderPath, { recursive: true }),
    });

    if (!created.success)
    {
      return created;
    }

    // Beside the folder of the key, so the rename stays within one folder of one file system.
    const unpackFolderPrefix = join(parentFolderPath, UNPACK_FOLDER_PREFIX);
    const unpackFolderPath = await attemptFileSystemCall({
      action: 'create a fresh folder at',
      path: unpackFolderPrefix,
      call: () => mkdtemp(unpackFolderPrefix),
    });

    if (!unpackFolderPath.success)
    {
      return unpackFolderPath;
    }

    try
    {
      return await moveUnpackedArchiveIntoPlace({
        key: addition.key,
        archive: addition.archive,
        expectedIntegrity: addition.expectedIntegrity,
        unpackFolderPath: unpackFolderPath.value,
      });
    }
    finally
    {
      await deleteUnpackFolderQuietly(unpackFolderPath.value);
    }
  };

  return {
    rootFolderPath: folders.rootFolderPath,
    has: has,
    add: async (addition) =>
    {
      try
      {
        return await addArchive(addition);
      }
      finally
      {
        // A no-op once the archive was read; frees the source of a stream add never read.
        addition.archive.destroy();
      }
    },
    getFolderPath: getFolderPath,
  };
};
