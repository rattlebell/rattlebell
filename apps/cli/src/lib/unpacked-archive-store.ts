import type { Readable } from 'node:stream';

import { chmod, lstat, mkdtemp, readdir, rename, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { Integrity } from '@rattlebell/contract/versions';

import type { ArchiveRules } from '@rattlebell/archive/rules';

import { unpackArchive } from '@rattlebell/archive/unpack';

import type { EntryOwner } from './entry-owner.ts';

import { buildOwnedNamePrefix, isEntryAbandoned, loadCurrentEntryOwner, parseEntryOwner } from './entry-owner.ts';
import { attemptFileSystemCall, createFolder, deleteFolderTree, visitFolderEntries } from './file-system.ts';
import { formatByteSize } from './format-byte-size.ts';

// The read side of a global store, one read-only folder per key, shared by every project of the user.
export type StoreFolders<TKey> = {
  has: (key: TKey) => Promise<boolean>;
  getFolderPath: (key: TKey) => string;
};

// Completes the unpacked tree while it is still writable and outside the store; a failure places nothing.
type PrepareTree = (treeFolderPath: string) => Promise<BellResult<null>>;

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
    prepareTree?: PrepareTree;
  }) => Promise<BellResult<{ folderPath: string; }>>;
};

export type FreeDiskBytesLoader = (folderPath: string) => Promise<BellResult<number>>;

type UnpackedArchiveStoreSettings<TKey> = {
  rootFolderPath: string;
  rules: ArchiveRules;
  // The folder of a key relative to the root; distinct keys map to distinct folders that hold no other key.
  toRelativeFolderPath: (key: TKey) => string;
  // loadFreeDiskBytes of file-system.ts, which a spec replaces, since it cannot fill a disk.
  loadFreeDiskBytes: FreeDiskBytesLoader;
};

// The add, the archive it reads, and the tree it unpacks, beside the folder of the key, so every rename stays on one file
// system.
type WorkFolder = {
  folderPath: string;
  archiveFilePath: string;
  treeFolderPath: string;
};

// mkdtemp appends the six random characters that close the name of an owned entry.
const WORK_FOLDER_PREFIX = '.unpack-';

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

// Linux and macOS refuse to move a folder the caller cannot write into another parent folder, since the rename updates
// its `..`, and APFS refuses it within one parent too; so the folder gets its write right back first.
export const moveStoreFolderAside = async (params: {
  folderPath: string;
  mode: number;
  asideFolderPath: string;
}): Promise<BellResult<null>> =>
{
  const writable = await attemptFileSystemCall({
    action: 'restore the write rights of',
    path: params.folderPath,
    call: async () =>
    {
      await chmod(params.folderPath, params.mode | 0o200);

      return null;
    },
  });

  if (!writable.success)
  {
    return writable;
  }

  return attemptFileSystemCall({
    action: `move the folder ${params.folderPath} to`,
    path: params.asideFolderPath,
    call: async () =>
    {
      await rename(params.folderPath, params.asideFolderPath);

      return null;
    },
  });
};

const removeFolderContentWriteRights = async (folderPath: string): Promise<BellResult<null>> =>
{
  return visitFolderEntries(folderPath, async (entry) =>
  {
    // chmod would follow the link, and what it leads to loses its write rights as an entry of its own.
    if (entry.stats.isSymbolicLink())
    {
      return { success: true, value: null };
    }

    if (entry.stats.isDirectory())
    {
      const contentRemoved = await removeFolderContentWriteRights(entry.path);

      if (!contentRemoved.success)
      {
        return contentRemoved;
      }
    }

    return removeEntryWriteRights(entry.path, entry.stats.mode);
  });
};

// The folder stands whole in place already, so a failure here answers the error and undoes nothing.
const removePlacedFolderWriteRights = async (folderPath: string): Promise<BellResult<null>> =>
{
  const folderStats = await attemptFileSystemCall({
    action: 'read the rights of',
    path: folderPath,
    call: () => lstat(folderPath),
  });

  if (!folderStats.success)
  {
    return folderStats;
  }

  return removeEntryWriteRights(folderPath, folderStats.value.mode);
};

const deleteWorkFolderQuietly = async (workFolderPath: string): Promise<void> =>
{
  try
  {
    await deleteFolderTree(workFolderPath);
  }
  catch
  {
    // A leftover work folder never stands at the place of a key, so it harms nothing, and a later sweep takes it.
  }
};

// A work folder an older bell named without its owner stays, since nothing tells whether its add still runs.
const sweepAbandonedWorkFolders = async (parentFolderPath: string, currentOwner: EntryOwner): Promise<void> =>
{
  const names = await attemptFileSystemCall({
    action: 'list the folder',
    path: parentFolderPath,
    call: () => readdir(parentFolderPath),
  });

  // A sweep that cannot list the folder leaves it, and the add meets the cause itself.
  if (!names.success)
  {
    return;
  }

  for (const name of names.value)
  {
    const folderOwner = parseEntryOwner(WORK_FOLDER_PREFIX, name);
    const folderPath = join(parentFolderPath, name);

    if (
      folderOwner !== null
      && (await isEntryAbandoned({ entryPath: folderPath, entryOwner: folderOwner, currentOwner: currentOwner }))
    )
    {
      await deleteWorkFolderQuietly(folderPath);
    }
  }
};

const validateFreeDiskBytes = async (params: {
  loadFreeDiskBytes: FreeDiskBytesLoader;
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

const createWorkFolder = async (parentFolderPath: string, owner: EntryOwner): Promise<BellResult<WorkFolder>> =>
{
  const prefix = join(parentFolderPath, buildOwnedNamePrefix(WORK_FOLDER_PREFIX, owner));
  const folderPath = await attemptFileSystemCall({
    action: 'create a fresh folder at',
    path: prefix,
    call: () => mkdtemp(prefix),
  });

  if (!folderPath.success)
  {
    return folderPath;
  }

  return {
    success: true,
    value: {
      folderPath: folderPath.value,
      archiveFilePath: join(folderPath.value, 'archive'),
      treeFolderPath: join(folderPath.value, 'tree'),
    },
  };
};

// A folder reaches the place of a key only by the rename of a whole one, so presence is wholeness.
const isStoreFolderPresent = async (folderPath: string): Promise<boolean> =>
{
  const stats = await attemptFileSystemCall({
    action: 'read the folder',
    path: folderPath,
    call: () => stat(folderPath),
  });

  // A failed stat counts as absent, so an add meets its cause and answers it as an error.
  return stats.success && stats.value.isDirectory();
};

const placeTree = async (params: {
  treeFolderPath: string;
  folderPath: string;
  prepareTree: PrepareTree | null;
}): Promise<BellResult<{ folderPath: string; }>> =>
{
  if (params.prepareTree !== null)
  {
    const prepared = await params.prepareTree(params.treeFolderPath);

    if (!prepared.success)
    {
      return prepared;
    }
  }

  // The top folder keeps its write right until it stands in place, as moveStoreFolderAside notes.
  const contentRemoved = await removeFolderContentWriteRights(params.treeFolderPath);

  if (!contentRemoved.success)
  {
    return contentRemoved;
  }

  const renamed = await attemptFileSystemCall({
    action: `move the unpacked archive ${params.treeFolderPath} to`,
    path: params.folderPath,
    call: () => rename(params.treeFolderPath, params.folderPath),
  });

  if (!renamed.success)
  {
    // A concurrent add renamed its folder first, and every folder at that place is whole.
    return (await isStoreFolderPresent(params.folderPath))
      ? { success: true, value: { folderPath: params.folderPath } }
      : renamed;
  }

  const folderRemoved = await removePlacedFolderWriteRights(params.folderPath);

  if (!folderRemoved.success)
  {
    return folderRemoved;
  }

  return { success: true, value: { folderPath: params.folderPath } };
};

type WorkFolderAddition<TKey> = {
  settings: UnpackedArchiveStoreSettings<TKey>;
  folderPath: string;
  archive: Readable;
  expectedIntegrity: Integrity;
  expectedSizeBytes: number | null;
  // null for a tree that is whole as its archive unpacks.
  prepareTree: PrepareTree | null;
};

const unpackIntoWorkFolderAndPlace = async <TKey>(
  params: WorkFolderAddition<TKey>,
): Promise<BellResult<{ folderPath: string; }>> =>
{
  const owner = await loadCurrentEntryOwner();

  if (!owner.success)
  {
    return owner;
  }

  const parentFolderPath = dirname(params.folderPath);
  const created = await createFolder({ folderPath: parentFolderPath });

  if (!created.success)
  {
    return created;
  }

  await sweepAbandonedWorkFolders(parentFolderPath, owner.value);

  if (params.expectedSizeBytes !== null)
  {
    const archiveSpaceRefusal = await validateFreeDiskBytes({
      loadFreeDiskBytes: params.settings.loadFreeDiskBytes,
      folderPath: parentFolderPath,
      neededBytes: params.expectedSizeBytes,
      contentLabel: 'the archive',
    });

    if (archiveSpaceRefusal !== null)
    {
      return { success: false, error: archiveSpaceRefusal };
    }
  }

  const workFolder = await createWorkFolder(parentFolderPath, owner.value);

  if (!workFolder.success)
  {
    return workFolder;
  }

  try
  {
    const unpacked = await unpackArchive({
      stream: params.archive,
      archiveFilePath: workFolder.value.archiveFilePath,
      targetFolderPath: workFolder.value.treeFolderPath,
      expectedIntegrity: params.expectedIntegrity,
      expectedSizeBytes: params.expectedSizeBytes,
      rules: params.settings.rules,
      validateUnpackedSize: (unpackedBytes) =>
      {
        return validateFreeDiskBytes({
          loadFreeDiskBytes: params.settings.loadFreeDiskBytes,
          folderPath: parentFolderPath,
          neededBytes: unpackedBytes,
          contentLabel: 'the unpacked archive',
        });
      },
    });

    if (!unpacked.success)
    {
      return unpacked;
    }

    // Frees the space of the archive before the placement, which may write more, such as the prepare of a proof kit.
    const archiveDeleted = await attemptFileSystemCall({
      action: 'delete the archive file',
      path: workFolder.value.archiveFilePath,
      call: () => rm(workFolder.value.archiveFilePath),
    });

    if (!archiveDeleted.success)
    {
      return archiveDeleted;
    }

    return await placeTree({
      treeFolderPath: workFolder.value.treeFolderPath,
      folderPath: params.folderPath,
      prepareTree: params.prepareTree,
    });
  }
  finally
  {
    await deleteWorkFolderQuietly(workFolder.value.folderPath);
  }
};

// Sweeps the dead work folders beside the key, checks the free space, unpacks the archive into a fresh work folder, and
// places the unpacked tree. The work folder goes whatever that answers, and so does the archive stream.
const addThroughWorkFolder = async <TKey>(
  params: WorkFolderAddition<TKey>,
): Promise<BellResult<{ folderPath: string; }>> =>
{
  try
  {
    return await unpackIntoWorkFolderAndPlace(params);
  }
  finally
  {
    // A no-op once the archive was read; frees the source of a stream the add never read.
    params.archive.destroy();
  }
};

export const createUnpackedArchiveStore = <TKey>(
  settings: UnpackedArchiveStoreSettings<TKey>,
): UnpackedArchiveStore<TKey> =>
{
  const getFolderPath = (key: TKey): string =>
  {
    return join(settings.rootFolderPath, settings.toRelativeFolderPath(key));
  };

  return {
    has: (key) => isStoreFolderPresent(getFolderPath(key)),
    getFolderPath: getFolderPath,
    add: async (addition) =>
    {
      const folderPath = getFolderPath(addition.key);

      if (await isStoreFolderPresent(folderPath))
      {
        // The add reads none of the archive, so its source is freed here.
        addition.archive.destroy();

        return { success: true, value: { folderPath: folderPath } };
      }

      return addThroughWorkFolder({
        settings: settings,
        folderPath: folderPath,
        archive: addition.archive,
        expectedIntegrity: addition.expectedIntegrity,
        expectedSizeBytes: addition.expectedSizeBytes,
        prepareTree: addition.prepareTree ?? null,
      });
    },
  };
};
