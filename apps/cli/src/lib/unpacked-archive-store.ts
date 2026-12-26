import type { Readable } from 'node:stream';

import { createHash } from 'node:crypto';
import { chmod, lstat, mkdtemp, readdir, readlink, rename, rm, stat } from 'node:fs/promises';
import { hostname } from 'node:os';
import { dirname, join } from 'node:path';

import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { Integrity } from '@rattlebell/contract/versions';

import type { ArchiveRules } from '@rattlebell/archive/rules';

import { unpackArchive } from '@rattlebell/archive/unpack';

import {
  attemptFileSystemCall,
  attemptFileSystemCallTolerating,
  createFolder,
  deleteFolderTree,
  getSystemErrorCode,
} from './file-system.ts';

// The read side of a global store, one read-only folder per key, shared by every project of the user.
export type StoreFolders<TKey> = {
  rootFolderPath: string;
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

// The process an add runs in, which the name of its work folder carries, so a later add tells a live one from a dead.
type WorkFolderOwner = {
  // The hash of the host name and the pid namespace, as buildWorkFolderOwnerHash builds it.
  ownerHash: string;
  pid: number;
  startMs: number;
};

const WORK_FOLDER_PREFIX = '.unpack-';

// The six characters mkdtemp appends close the name.
const WORK_FOLDER_NAME_PATTERN = /^\.unpack-(?<ownerHash>[0-9a-f]{12})-(?<pid>\d+)-(?<startMs>\d+)-[0-9A-Za-z]{6}$/u;

// A pid of another host or pid namespace says nothing here, so only age tells its work folder dead.
const FOREIGN_WORK_FOLDER_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

// The link names the pid namespace on Linux, such as `pid:[4026531836]`; macOS has no /proc.
const PID_NAMESPACE_LINK_PATH = '/proc/self/ns/pid';

// Two processes on one host name may run in distinct pid namespaces, such as containers that share the network of the
// host, where one pid names distinct processes; so the hash covers both.
export const buildWorkFolderOwnerHash = (hostName: string, pidNamespace: string): string =>
{
  return createHash('sha256').update(`${hostName}\n${pidNamespace}`).digest('hex').slice(0, 12);
};

// The empty text where the system has no pid namespace link.
export const loadCurrentPidNamespace = async (): Promise<BellResult<string>> =>
{
  const pidNamespace = await attemptFileSystemCallTolerating({
    action: 'read the link',
    path: PID_NAMESPACE_LINK_PATH,
    toleratedSystemCodes: ['ENOENT'],
    call: () => readlink(PID_NAMESPACE_LINK_PATH),
  });

  if (!pidNamespace.success)
  {
    return pidNamespace;
  }

  return { success: true, value: pidNamespace.value ?? '' };
};

const loadWorkFolderOwnerOnce = async (): Promise<BellResult<WorkFolderOwner>> =>
{
  const pidNamespace = await loadCurrentPidNamespace();

  if (!pidNamespace.success)
  {
    return pidNamespace;
  }

  return {
    success: true,
    value: {
      ownerHash: buildWorkFolderOwnerHash(hostname(), pidNamespace.value),
      pid: process.pid,
      startMs: Math.round(performance.timeOrigin),
    },
  };
};

// The pid namespace of a process never changes, so the first load holds for every add of the process.
let currentWorkFolderOwner: Promise<BellResult<WorkFolderOwner>> | null = null;

const loadCurrentWorkFolderOwner = (): Promise<BellResult<WorkFolderOwner>> =>
{
  currentWorkFolderOwner ??= loadWorkFolderOwnerOnce();

  return currentWorkFolderOwner;
};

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
  const writable = await restoreStoreFolderWriteRight({ folderPath: params.folderPath, mode: params.mode });

  if (!writable.success)
  {
    return writable;
  }

  return moveWritableStoreFolder({ folderPath: params.folderPath, asideFolderPath: params.asideFolderPath });
};

const restoreStoreFolderWriteRight = async (params: {
  folderPath: string;
  mode: number;
}): Promise<BellResult<null>> =>
{
  return attemptFileSystemCall({
    action: 'restore the write rights of',
    path: params.folderPath,
    call: async () =>
    {
      await chmod(params.folderPath, params.mode | 0o200);

      return null;
    },
  });
};

const moveWritableStoreFolder = async (params: {
  folderPath: string;
  asideFolderPath: string;
}): Promise<BellResult<null>> =>
{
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

  // chmod would follow the link, and what it leads to loses its write rights as an entry of its own.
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

const parseWorkFolderOwner = (folderName: string): WorkFolderOwner | null =>
{
  const groups = WORK_FOLDER_NAME_PATTERN.exec(folderName)?.groups;

  if (groups?.['ownerHash'] === undefined || groups['pid'] === undefined || groups['startMs'] === undefined)
  {
    return null;
  }

  return { ownerHash: groups['ownerHash'], pid: Number(groups['pid']), startMs: Number(groups['startMs']) };
};

// EPERM names a process that runs under another user.
const isProcessRunning = (pid: number): boolean =>
{
  try
  {
    process.kill(pid, 0);

    return true;
  }
  catch (e)
  {
    return getSystemErrorCode(e) !== 'ESRCH';
  }
};

const isWorkFolderAbandoned = async (params: {
  folderPath: string;
  folderOwner: WorkFolderOwner;
  currentOwner: WorkFolderOwner;
}): Promise<boolean> =>
{
  if (params.folderOwner.ownerHash === params.currentOwner.ownerHash)
  {
    return params.folderOwner.pid === params.currentOwner.pid
      ? params.folderOwner.startMs !== params.currentOwner.startMs
      : !isProcessRunning(params.folderOwner.pid);
  }

  const stats = await attemptFileSystemCall({
    action: 'read the age of',
    path: params.folderPath,
    call: () => lstat(params.folderPath),
  });

  return stats.success && Date.now() - stats.value.mtimeMs > FOREIGN_WORK_FOLDER_MAX_AGE_MS;
};

// A work folder an older bell named without its owner stays, since nothing tells whether its add still runs.
const sweepAbandonedWorkFolders = async (parentFolderPath: string, currentOwner: WorkFolderOwner): Promise<void> =>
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
    const folderOwner = parseWorkFolderOwner(name);
    const folderPath = join(parentFolderPath, name);

    if (
      folderOwner !== null
      && (await isWorkFolderAbandoned({ folderPath: folderPath, folderOwner: folderOwner, currentOwner: currentOwner }))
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
    message:
      `rattlebell needs ${params.neededBytes} bytes free in ${params.folderPath} for ${params.contentLabel}, but its file system has ${freeBytes.value} bytes free.`,
    fix: `Free at least ${
      params.neededBytes - freeBytes.value
    } more bytes on the file system of ${params.folderPath}, or set RATTLEBELL_HOME to a folder on a disk with room, then run the same command again.`,
  };
};

const createWorkFolder = async (parentFolderPath: string, owner: WorkFolderOwner): Promise<BellResult<WorkFolder>> =>
{
  const prefix = join(parentFolderPath, `${WORK_FOLDER_PREFIX}${owner.ownerHash}-${owner.pid}-${owner.startMs}-`);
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

type WorkFolderAddition<TKey> = {
  settings: UnpackedArchiveStoreSettings<TKey>;
  folderPath: string;
  archive: Readable;
  expectedIntegrity: Integrity;
  expectedSizeBytes: number | null;
  placeUnpackedTree: (workFolder: WorkFolder) => Promise<BellResult<{ folderPath: string; }>>;
};

const unpackIntoWorkFolderAndPlace = async <TKey>(
  params: WorkFolderAddition<TKey>,
): Promise<BellResult<{ folderPath: string; }>> =>
{
  const owner = await loadCurrentWorkFolderOwner();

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

    return await params.placeUnpackedTree(workFolder.value);
  }
  finally
  {
    await deleteWorkFolderQuietly(workFolder.value.folderPath);
  }
};

// The core of every add: sweeps the dead work folders beside the key, checks the free space, unpacks the archive into a
// fresh work folder, and hands the unpacked tree to the placement; the work folder goes whatever it answers, and so
// does the archive stream.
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

const createStoreFolders = <TKey>(params: {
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

export const createUnpackedArchiveStore = <TKey>(
  settings: UnpackedArchiveStoreSettings<TKey>,
): UnpackedArchiveStore<TKey> =>
{
  const folders = createStoreFolders({
    rootFolderPath: settings.rootFolderPath,
    toRelativeFolderPath: settings.toRelativeFolderPath,
  });

  const placeTreeKeepingStanding = async (params: {
    key: TKey;
    folderPath: string;
    // null for a tree that is whole as its archive unpacks.
    prepareTree: PrepareTree | null;
    workFolder: WorkFolder;
  }): Promise<BellResult<{ folderPath: string; }>> =>
  {
    if (params.prepareTree !== null)
    {
      const prepared = await params.prepareTree(params.workFolder.treeFolderPath);

      if (!prepared.success)
      {
        return prepared;
      }
    }

    // The top folder keeps its write right until it stands in place, as moveStoreFolderAside notes.
    const contentRemoved = await removeFolderContentWriteRights(params.workFolder.treeFolderPath);

    if (!contentRemoved.success)
    {
      return contentRemoved;
    }

    const renamed = await attemptFileSystemCall({
      action: `move the unpacked archive ${params.workFolder.treeFolderPath} to`,
      path: params.folderPath,
      call: () => rename(params.workFolder.treeFolderPath, params.folderPath),
    });

    if (!renamed.success)
    {
      // A concurrent add renamed its folder first, and every folder at that place is whole.
      return (await folders.has(params.key)) ? { success: true, value: { folderPath: params.folderPath } } : renamed;
    }

    const folderRemoved = await removePlacedFolderWriteRights(params.folderPath);

    if (!folderRemoved.success)
    {
      return folderRemoved;
    }

    return { success: true, value: { folderPath: params.folderPath } };
  };

  return {
    ...folders,
    add: async (addition) =>
    {
      const folderPath = folders.getFolderPath(addition.key);

      if (await folders.has(addition.key))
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
        placeUnpackedTree: (workFolder) =>
        {
          return placeTreeKeepingStanding({
            key: addition.key,
            folderPath: folderPath,
            prepareTree: addition.prepareTree ?? null,
            workFolder: workFolder,
          });
        },
      });
    },
  };
};
