import { createHash } from 'node:crypto';
import { lstat, readlink } from 'node:fs/promises';
import { hostname } from 'node:os';

import type { BellResult } from '@rattlebell/contract/errors';

import { attemptFileSystemCall, attemptFileSystemCallTolerating, getSystemErrorCode } from './file-system.ts';

// The process that made an entry of a store, which the name of the entry carries, so a later process tells the entry of
// a living one from that of a dead.
export type EntryOwner = {
  // The hash of the host name and the pid namespace, as buildOwnerHash builds it.
  ownerHash: string;
  pid: number;
  startMs: number;
};

// What follows the prefix of the kind of the entry. Six random characters close the name.
const OWNER_NAME_PATTERN = /^(?<ownerHash>[0-9a-f]{12})-(?<pid>\d+)-(?<startMs>\d+)-[0-9A-Za-z]{6}$/u;

// A pid of another host or pid namespace says nothing here, so only age tells its entry abandoned.
const FOREIGN_ENTRY_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

// The link names the pid namespace on Linux, such as `pid:[4026531836]`; macOS has no /proc.
const PID_NAMESPACE_LINK_PATH = '/proc/self/ns/pid';

// Two processes on one host name may run in distinct pid namespaces, such as containers that share the network of the
// host, where one pid names distinct processes; so the hash covers both.
export const buildOwnerHash = (hostName: string, pidNamespace: string): string =>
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

const loadEntryOwnerOnce = async (): Promise<BellResult<EntryOwner>> =>
{
  const pidNamespace = await loadCurrentPidNamespace();

  if (!pidNamespace.success)
  {
    return pidNamespace;
  }

  return {
    success: true,
    value: {
      ownerHash: buildOwnerHash(hostname(), pidNamespace.value),
      pid: process.pid,
      startMs: Math.round(performance.timeOrigin),
    },
  };
};

// The pid namespace of a process never changes, so the first load holds for every entry of the process.
let currentEntryOwner: Promise<BellResult<EntryOwner>> | null = null;

export const loadCurrentEntryOwner = (): Promise<BellResult<EntryOwner>> =>
{
  currentEntryOwner ??= loadEntryOwnerOnce();

  return currentEntryOwner;
};

// The name of an entry up to its six random characters, which the caller appends.
export const buildOwnedNamePrefix = (kindPrefix: string, owner: EntryOwner): string =>
{
  return `${kindPrefix}${owner.ownerHash}-${owner.pid}-${owner.startMs}-`;
};

// Null for a name of another kind, and for one that carries no owner.
export const parseEntryOwner = (kindPrefix: string, entryName: string): EntryOwner | null =>
{
  if (!entryName.startsWith(kindPrefix))
  {
    return null;
  }

  const groups = OWNER_NAME_PATTERN.exec(entryName.slice(kindPrefix.length))?.groups;

  if (groups?.['ownerHash'] === undefined || groups['pid'] === undefined || groups['startMs'] === undefined)
  {
    return null;
  }

  return { ownerHash: groups['ownerHash'], pid: Number(groups['pid']), startMs: Number(groups['startMs']) };
};

// Whether the pids of the two name processes of one host and one pid namespace.
export const isSameHostOwner = (left: EntryOwner, right: EntryOwner): boolean =>
{
  return left.ownerHash === right.ownerHash;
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

// Whether the owner of the entry is dead. A pid the system gave to another process since counts as living.
export const isEntryAbandoned = async (params: {
  entryPath: string;
  entryOwner: EntryOwner;
  currentOwner: EntryOwner;
}): Promise<boolean> =>
{
  if (isSameHostOwner(params.entryOwner, params.currentOwner))
  {
    return params.entryOwner.pid === params.currentOwner.pid
      ? params.entryOwner.startMs !== params.currentOwner.startMs
      : !isProcessRunning(params.entryOwner.pid);
  }

  const stats = await attemptFileSystemCall({
    action: 'read the age of',
    path: params.entryPath,
    call: () => lstat(params.entryPath),
  });

  return stats.success && Date.now() - stats.value.mtimeMs > FOREIGN_ENTRY_MAX_AGE_MS;
};
