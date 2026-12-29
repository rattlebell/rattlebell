import { randomBytes } from 'node:crypto';
import { readdir, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { setTimeout as waitFor } from 'node:timers/promises';

import type { BellError, BellErrorCode, BellResult } from '@rattlebell/contract/errors';

import type { EntryOwner } from './entry-owner.ts';

import {
  buildOwnedNamePrefix,
  isEntryAbandoned,
  isSameHostOwner,
  loadCurrentEntryOwner,
  parseEntryOwner,
} from './entry-owner.ts';
import { attemptFileSystemCall, deleteLeftoverFile } from './file-system.ts';

type FolderClaimTaken = {
  kind: 'taken';
  // Deleting this file gives the folder back. One that nobody could delete holds the folder until this process ends, and
  // the next claim then deletes it.
  claimFilePath: string;
};

type FolderClaimHeld = {
  kind: 'held';
  // The claim of the other holder.
  claimFilePath: string;
  // Null for a holder on another host or in another container, whose pid names no process here.
  pid: number | null;
};

type FolderClaim = FolderClaimTaken | FolderClaimHeld;

// What the error says of a folder that another holder has.
type HeldFolderTexts = {
  code: BellErrorCode;
  // What the holder does, without a full stop, such as "Another bell changes the kept programs".
  holderClause: string;
  // What to run again, such as "the same command".
  rerunText: string;
};

const buildHeldError = (held: HeldFolderTexts, claim: FolderClaimHeld): BellError =>
{
  const holderText = claim.pid === null ? 'on another host or in another container' : `the process ${claim.pid}`;

  return {
    code: held.code,
    message: `${held.holderClause}, ${holderText}.`,
    fix:
      `Wait until it has ended, then run ${held.rerunText} again. If no such run exists any more, delete ${claim.claimFilePath}, then run it again.`,
  };
};

const getClaimFilePrefix = (folderPath: string, shared: boolean): string =>
{
  return `${basename(folderPath)}.claim-${shared ? 'shared-' : ''}`;
};

const createClaimFile = async (folderPath: string, owner: EntryOwner, shared: boolean): Promise<BellResult<string>> =>
{
  const randomEnd = randomBytes(3).toString('hex');
  const claimFileName = `${buildOwnedNamePrefix(getClaimFilePrefix(folderPath, shared), owner)}${randomEnd}`;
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
  shared: boolean;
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
    // Shared users only conflict with an exclusive claim. An exclusive user sees both kinds.
    const claimOwner = parseEntryOwner(getClaimFilePrefix(params.folderPath, false), name)
      ?? (params.shared ? null : parseEntryOwner(getClaimFilePrefix(params.folderPath, true), name));

    if (claimOwner === null || claimFilePath === params.ownClaimFilePath)
    {
      continue;
    }

    if (await isEntryAbandoned({ entryPath: claimFilePath, entryOwner: claimOwner, currentOwner: params.owner }))
    {
      // One that stays refuses nobody, and the next claim tries again.
      await deleteLeftoverFile(claimFilePath);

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

// Write the claim before reading others, so of two conflicting calls at least one sees the other. Both may see each
// other and both be held off, which is safe. Nobody deletes a living owner's claim, so no takeover can race.
const claimFolder = async (folderPath: string, shared: boolean): Promise<BellResult<FolderClaim>> =>
{
  const owner = await loadCurrentEntryOwner();

  if (!owner.success)
  {
    return owner;
  }

  const claimFilePath = await createClaimFile(folderPath, owner.value, shared);

  if (!claimFilePath.success)
  {
    return claimFilePath;
  }

  const otherHolder = await findOtherHolder({
    folderPath: folderPath,
    ownClaimFilePath: claimFilePath.value,
    shared: shared,
    owner: owner.value,
  });

  if (!otherHolder.success)
  {
    await deleteLeftoverFile(claimFilePath.value);

    return otherHolder;
  }

  if (otherHolder.value !== null)
  {
    await deleteLeftoverFile(claimFilePath.value);

    return { success: true, value: otherHolder.value };
  }

  return { success: true, value: { kind: 'taken', claimFilePath: claimFilePath.value } };
};

type FolderClaimRequest = {
  // Its parent stands already. Only the name, not the folder itself, is needed for the claim.
  folderPath: string;
  // Shared runs may overlap one another, but never an exclusive run.
  shared?: boolean;
  held: HeldFolderTexts;
  // Only for short writes. A build or a prompt gives a second caller an answer at once.
  waitMs?: number;
};

// For a command that learns which folders it needs while it runs. Release each in the finally of that command.
export const takeFolderClaim = async (params: FolderClaimRequest): Promise<BellResult<() => Promise<void>>> =>
{
  const until = performance.now() + (params.waitMs ?? 0);
  let claim = await claimFolder(params.folderPath, params.shared ?? false);

  while (claim.success && claim.value.kind === 'held' && performance.now() < until)
  {
    // Two writers can both see the other. Give them different chances to go first next time.
    await waitFor(20 + Math.floor(Math.random() * 40));
    claim = await claimFolder(params.folderPath, params.shared ?? false);
  }

  if (!claim.success)
  {
    return claim;
  }

  if (claim.value.kind === 'held')
  {
    return { success: false, error: buildHeldError(params.held, claim.value) };
  }

  const path = claim.value.claimFilePath;

  return { success: true, value: () => deleteLeftoverFile(path) };
};

// Holds the folder for this run and gives it back whatever the run answers or throws.
export const runInClaimedFolder = async <T>(
  params: FolderClaimRequest & {
    run: () => Promise<BellResult<T>>;
  },
): Promise<BellResult<T>> =>
{
  const claim = await takeFolderClaim(params);

  if (!claim.success)
  {
    return claim;
  }

  try
  {
    return await params.run();
  }
  finally
  {
    await claim.value();
  }
};
