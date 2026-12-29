import { mkdtemp, readdir } from 'node:fs/promises';
import { join } from 'node:path';

import type { BellError, BellResult } from '@rattlebell/contract/errors';

import type { EntryOwner } from './entry-owner.ts';
import type { PackageStore } from './store.ts';

import { buildOwnedNamePrefix, isEntryAbandoned, loadCurrentEntryOwner, parseEntryOwner } from './entry-owner.ts';
import { attemptFileSystemCall, createFolder, deleteFolder } from './file-system.ts';

// Only an entry of the prefix that names its owner goes. One an older bell named without its owner stays, since nothing
// tells whether its job still runs.
const sweepAbandonedWorkFolders = async (params: {
  parentFolderPath: string;
  prefix: string;
  currentOwner: EntryOwner;
}): Promise<void> =>
{
  const names = await attemptFileSystemCall({
    action: 'list the folder',
    path: params.parentFolderPath,
    call: () => readdir(params.parentFolderPath),
  });

  // A sweep that cannot list the folder leaves it, and the job meets the cause itself.
  if (!names.success)
  {
    return;
  }

  for (const name of names.value)
  {
    const folderOwner = parseEntryOwner(params.prefix, name);
    const folderPath = join(params.parentFolderPath, name);

    if (
      folderOwner !== null
      && (await isEntryAbandoned({ entryPath: folderPath, entryOwner: folderOwner, currentOwner: params.currentOwner }))
    )
    {
      // One that stays harms nothing, and the next sweep tries again.
      await deleteFolder(folderPath);
    }
  }
};

// Runs a job of bell in a folder nothing wrote to before, and deletes the folder after every end of the job this process
// sees. First sweeps the folders beside it whose process is dead.
export const runInNewWorkFolder = async <T>(params: {
  // Created where it is missing.
  parentFolderPath: string;
  prefix: string;
  run: (workFolderPath: string) => Promise<BellResult<T>>;
  // Takes the error of a work folder that could not be deleted; the answer of the job stands either way.
  reportLeftover: (error: BellError) => void;
}): Promise<BellResult<T>> =>
{
  const owner = await loadCurrentEntryOwner();

  if (!owner.success)
  {
    return owner;
  }

  const parentFolder = await createFolder({ folderPath: params.parentFolderPath });

  if (!parentFolder.success)
  {
    return parentFolder;
  }

  await sweepAbandonedWorkFolders({
    parentFolderPath: params.parentFolderPath,
    prefix: params.prefix,
    currentOwner: owner.value,
  });

  // mkdtemp appends the six random characters that close the name of an owned entry.
  const pathPrefix = join(params.parentFolderPath, buildOwnedNamePrefix(params.prefix, owner.value));
  const workFolderPath = await attemptFileSystemCall({
    action: 'create a fresh folder at',
    path: pathPrefix,
    call: () => mkdtemp(pathPrefix),
  });

  if (!workFolderPath.success)
  {
    return workFolderPath;
  }

  try
  {
    return await params.run(workFolderPath.value);
  }
  finally
  {
    const deleted = await deleteFolder(workFolderPath.value);

    if (!deleted.success)
    {
      params.reportLeftover(deleted.error);
    }
  }
};

// Runs a job on files of no folder of the user, in a new work folder of the package store.
export const runInStoreWorkFolder = async <T>(params: {
  store: Pick<PackageStore, 'rootFolderPath'>;
  jobName: 'format' | 'program-build' | 'contracts-build' | 'capability-run';
  run: (workFolderPath: string) => Promise<BellResult<T>>;
}): Promise<BellResult<T>> =>
{
  return runInNewWorkFolder({
    parentFolderPath: params.store.rootFolderPath,
    // A dot name, which no package name can take, so it never meets a folder of the package store.
    prefix: `.${params.jobName}-`,
    run: params.run,
    // It harms nothing, and the sweep of a later run of the job takes it.
    reportLeftover: () => null,
  });
};
