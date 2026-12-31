import type { Stats } from 'node:fs';
import type { Readable } from 'node:stream';

import { chmod, lstat, rename, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import type { BellResult } from '@rattlebell/contract/errors';
import type { Integrity } from '@rattlebell/contract/versions';

import type { ArchiveRules } from '@rattlebell/archive/rules';

import { unpackArchive } from '@rattlebell/archive/unpack';

import type { FreeDiskBytesLoader } from './file-system.ts';

import {
  attemptFileSystemCall,
  createFileWhole,
  deleteFolder,
  loadEntryStats,
  validateFreeDiskBytes,
  visitFolderEntries,
} from './file-system.ts';
import { runInNewWorkFolder } from './work-folder.ts';

// The read side of a global store, one read-only folder per key, shared by every project of the user.
export type StoreFolders<TKey> = {
  has: (key: TKey) => Promise<boolean>;
  getFolderPath: (key: TKey) => string;
};

// Completes the unpacked tree while it is still writable and outside the store; a failure places nothing.
type PrepareTree = (treeFolderPath: string) => Promise<BellResult<null>>;

export type ArchiveSource = {
  archive: Readable;
  // After the file is closed and before the work folder goes. A failed download can keep its prefix.
  onUnpackFailure?: (archiveFilePath: string) => Promise<void>;
};

// A global store of unpacked archives.
export type UnpackedArchiveStore<TKey> = StoreFolders<TKey> & {
  // Unpacks the archive into the store after its integrity holds; the folder of the key appears whole or not at all.
  // Consumes the archive stream whatever it answers: a stream it does not read, it destroys.
  add: (
    params: ArchiveSource & {
      key: TKey;
      expectedIntegrity: Integrity;
      // The size of the archive the registry lists; null where the caller knows none, such as from a lockfile.
      expectedSizeBytes: number | null;
      prepareTree?: PrepareTree;
    },
  ) => Promise<BellResult<{ folderPath: string; }>>;
};

type UnpackedArchiveStoreSettings<TKey> = {
  rootFolderPath: string;
  rules: ArchiveRules;
  // The folder of a key relative to the root; distinct keys map to distinct folders that hold no other key.
  toRelativeFolderPath: (key: TKey) => string;
  // loadFreeDiskBytes of file-system.ts, which a spec replaces, since it cannot fill a disk.
  loadFreeDiskBytes: FreeDiskBytesLoader;
};

const WORK_FOLDER_PREFIX = '.unpack-';

// The convention of https://bford.info/cachedir/. A backup program can skip the folder that holds this file.
const CACHE_TAG_FILE_NAME = 'CACHEDIR.TAG';
const CACHE_TAG_CONTENT = `Signature: 8a477f597d28d172789f06886806bc55
# This file marks a cache folder of bell, which downloads the files here again when it needs them.
# For information about cache directory tags see https://bford.info/cachedir/
`;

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
  stats: Stats;
  asideFolderPath: string;
}): Promise<BellResult<null>> =>
{
  const { mode, dev, ino } = params.stats;
  const writable = await attemptFileSystemCall({
    action: 'restore the write rights of',
    path: params.folderPath,
    call: async () =>
    {
      await chmod(params.folderPath, mode | 0o200);

      return null;
    },
  });

  if (!writable.success)
  {
    return writable;
  }

  const moved = await attemptFileSystemCall({
    action: `move the folder ${params.folderPath} to`,
    path: params.asideFolderPath,
    call: async () =>
    {
      await rename(params.folderPath, params.asideFolderPath);

      return null;
    },
  });

  if (moved.success || (mode & 0o200) !== 0)
  {
    return moved;
  }

  // The added write right belongs to this move alone. A concurrent prune can have taken the folder
  // away and an install can have put another one in its place.
  const current = await loadEntryStats(params.folderPath);

  if (!current.success || !current.value?.isDirectory() || current.value.dev !== dev || current.value.ino !== ino)
  {
    return moved;
  }

  const restored = await attemptFileSystemCall({
    action: 'restore the rights of',
    path: params.folderPath,
    call: async () =>
    {
      await chmod(params.folderPath, mode);

      return null;
    },
  });

  return restored.success ? moved : restored;
};

// Move the tree off its public name before deleting any file. An interrupted removal leaves the same work
// folder as an interrupted install, so the next install knows how to reclaim it.
export const deleteUnpackedFolder = async (folderPath: string): Promise<BellResult<null>> =>
{
  const entry = await loadEntryStats(folderPath);

  if (!entry.success)
  {
    return entry;
  }

  if (entry.value === null || !entry.value.isDirectory())
  {
    return { success: true, value: null };
  }

  const stats = entry.value;

  return runInNewWorkFolder({
    parentFolderPath: dirname(folderPath),
    prefix: WORK_FOLDER_PREFIX,
    run: async (workFolderPath) =>
    {
      const aside = join(workFolderPath, 'tree');
      const moved = await moveStoreFolderAside({ folderPath: folderPath, stats: stats, asideFolderPath: aside });

      return moved.success ? deleteFolder(aside) : moved;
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

type WorkFolderAddition<TKey> = ArchiveSource & {
  settings: UnpackedArchiveStoreSettings<TKey>;
  folderPath: string;
  expectedIntegrity: Integrity;
  expectedSizeBytes: number | null;
  // null for a tree that is whole as its archive unpacks.
  prepareTree: PrepareTree | null;
};

const unpackAndPlace = async <TKey>(
  params: WorkFolderAddition<TKey>,
  workFolderPath: string,
): Promise<BellResult<{ folderPath: string; }>> =>
{
  // The archive and the tree lie beside the folder of the key, so every rename stays on one file system.
  const parentFolderPath = dirname(params.folderPath);
  const archiveFilePath = join(workFolderPath, 'archive');
  const treeFolderPath = join(workFolderPath, 'tree');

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

  const unpacked = await unpackArchive({
    stream: params.archive,
    archiveFilePath: archiveFilePath,
    targetFolderPath: treeFolderPath,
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
    await params.onUnpackFailure?.(archiveFilePath);
    return unpacked;
  }

  // Frees the space of the archive before the placement, which may write more, such as the prepare of a proof kit.
  const archiveDeleted = await attemptFileSystemCall({
    action: 'delete the archive file',
    path: archiveFilePath,
    call: () => rm(archiveFilePath),
  });

  if (!archiveDeleted.success)
  {
    return archiveDeleted;
  }

  return placeTree({
    treeFolderPath: treeFolderPath,
    folderPath: params.folderPath,
    prepareTree: params.prepareTree,
  });
};

// Checks the free space, unpacks the archive into a fresh work folder, and places the unpacked tree. The work folder goes
// whatever that answers, and so does the archive stream.
const addThroughWorkFolder = async <TKey>(
  params: WorkFolderAddition<TKey>,
): Promise<BellResult<{ folderPath: string; }>> =>
{
  try
  {
    return await runInNewWorkFolder({
      parentFolderPath: dirname(params.folderPath),
      prefix: WORK_FOLDER_PREFIX,
      run: (workFolderPath) => unpackAndPlace(params, workFolderPath),
    });
  }
  finally
  {
    // A no-op once the archive was read; frees the source of a stream the add never read.
    params.archive.destroy();
  }
};

// The archive stands already, so a tag that cannot be written fails nothing.
const markCacheFolder = async (rootFolderPath: string): Promise<void> =>
{
  const filePath = join(rootFolderPath, CACHE_TAG_FILE_NAME);
  const entry = await loadEntryStats(filePath);

  if (entry.success && entry.value === null)
  {
    await createFileWhole({ filePath: filePath, content: CACHE_TAG_CONTENT });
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

      const added = await addThroughWorkFolder({
        ...addition,
        settings: settings,
        folderPath: folderPath,
        prepareTree: addition.prepareTree ?? null,
      });

      if (added.success)
      {
        await markCacheFolder(settings.rootFolderPath);
      }

      return added;
    },
  };
};
