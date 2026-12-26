import { randomBytes } from 'node:crypto';
import { readdir, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

import type { BellResult } from '@rattlebell/contract/errors';

import type { EntryOwner } from './entry-owner.ts';

import {
  buildOwnedNamePrefix,
  isEntryAbandoned,
  isSameHostOwner,
  loadCurrentEntryOwner,
  parseEntryOwner,
} from './entry-owner.ts';
import { attemptFileSystemCall, deleteFiles } from './file-system.ts';

type FolderClaimTaken = {
  kind: 'taken';
  claimFilePath: string;
};

type FolderClaimHeld = {
  kind: 'held';
  // The claim of the other holder.
  claimFilePath: string;
  // Null for a holder on another host or in another container, whose pid names no process here.
  pid: number | null;
};

export type FolderClaim = FolderClaimTaken | FolderClaimHeld;

const getClaimFilePrefix = (folderPath: string): string =>
{
  return `${basename(folderPath)}.claim-`;
};

const createClaimFile = async (folderPath: string, owner: EntryOwner): Promise<BellResult<string>> =>
{
  const randomEnd = randomBytes(3).toString('hex');
  const claimFileName = `${buildOwnedNamePrefix(getClaimFilePrefix(folderPath), owner)}${randomEnd}`;
  const claimFilePath = join(dirname(folderPath), claimFileName);

  return attemptFileSystemCall({
    action: 'create the file',
    path: claimFilePath,
    call: async () =>
    {
      await writeFile(claimFilePath, '', { flag: 'wx' });

      return claimFilePath;
    },
  });
};

// The first claim of the folder beside the own one whose owner lives; null when none is. Deletes the claims of the dead.
const findOtherHolder = async (params: {
  folderPath: string;
  ownClaimFilePath: string;
  owner: EntryOwner;
}): Promise<BellResult<FolderClaimHeld | null>> =>
{
  const parentFolderPath = dirname(params.folderPath);
  const names = await attemptFileSystemCall({
    action: 'list the folder',
    path: parentFolderPath,
    call: () => readdir(parentFolderPath),
  });

  if (!names.success)
  {
    return names;
  }

  for (const name of names.value)
  {
    const claimFilePath = join(parentFolderPath, name);
    const claimOwner = parseEntryOwner(getClaimFilePrefix(params.folderPath), name);

    if (claimOwner === null || claimFilePath === params.ownClaimFilePath)
    {
      continue;
    }

    if (await isEntryAbandoned({ entryPath: claimFilePath, entryOwner: claimOwner, currentOwner: params.owner }))
    {
      // One that stays refuses nobody, and the next claim tries again.
      await deleteFiles([claimFilePath]);

      continue;
    }

    return {
      success: true,
      value: {
        kind: 'held',
        claimFilePath: claimFilePath,
        pid: isSameHostOwner(claimOwner, params.owner) ? claimOwner.pid : null,
      },
    };
  }

  return { success: true, value: null };
};

// A claim that cannot be deleted holds the folder until this process ends, and the next claim then deletes it.
export const deleteFolderClaim = async (claimFilePath: string): Promise<void> =>
{
  await deleteFiles([claimFilePath]);
};

// Claims the folder, which stands, for this call alone, also against another one of this process. The own claim is
// written before the others are read, so of two calls at least one sees the other. Both may see each other and both be
// held off, which is safe, and nobody ever deletes the claim of a living owner, so no takeover can race.
export const claimFolder = async (folderPath: string): Promise<BellResult<FolderClaim>> =>
{
  const owner = await loadCurrentEntryOwner();

  if (!owner.success)
  {
    return owner;
  }

  const claimFilePath = await createClaimFile(folderPath, owner.value);

  if (!claimFilePath.success)
  {
    return claimFilePath;
  }

  const otherHolder = await findOtherHolder({
    folderPath: folderPath,
    ownClaimFilePath: claimFilePath.value,
    owner: owner.value,
  });

  if (!otherHolder.success)
  {
    await deleteFolderClaim(claimFilePath.value);

    return otherHolder;
  }

  if (otherHolder.value !== null)
  {
    await deleteFolderClaim(claimFilePath.value);

    return { success: true, value: otherHolder.value };
  }

  return { success: true, value: { kind: 'taken', claimFilePath: claimFilePath.value } };
};
