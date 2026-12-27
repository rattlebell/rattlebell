import { randomUUID } from 'node:crypto';
import { lstat, stat, symlink, unlink } from 'node:fs/promises';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';

import type { BellResult } from '@rattlebell/contract/errors';
import type { ProgramName } from '@rattlebell/contract/names';

import type { ProgramStore } from './program-store.ts';

import { attemptSystemCall } from '@rattlebell/contract/system-call';

import {
  attemptFileSystemCall,
  attemptFileSystemCallTolerating,
  createFolder,
  getSystemErrorCode,
  loadLinkTarget,
  saveLinkAtomically,
} from './file-system.ts';

// The path of a command, and the program whose link belongs there.
export type CommandPlace = {
  programs: ProgramStore;
  name: ProgramName;
  linkPath: string;
};

type CommandPlaceStateFree = {
  kind: 'free';
};

// A link of bell to a program of the name in the program store, of whatever version, and also once the store lost it.
type CommandPlaceStateOwnLink = {
  kind: 'own-link';
  targetPath: string;
};

// Anything else, which bell neither changes nor deletes.
type CommandPlaceStateTaken = {
  kind: 'taken';
};

export type CommandPlaceState = CommandPlaceStateFree | CommandPlaceStateOwnLink | CommandPlaceStateTaken;

// Why a change of an own link found none.
type OwnLinkMissing = Exclude<CommandPlaceState['kind'], 'own-link'>;

const EXECUTE_RIGHT_BITS = 0o111;

export const loadCommandPlaceState = async (place: CommandPlace): Promise<BellResult<CommandPlaceState>> =>
{
  const targetPath = await loadLinkTarget(place.linkPath);

  if (!targetPath.success)
  {
    return targetPath;
  }

  if (targetPath.value !== null)
  {
    return {
      success: true,
      value: place.programs.isProgramFilePath(targetPath.value, place.name)
        ? { kind: 'own-link', targetPath: targetPath.value }
        : { kind: 'taken' },
    };
  }

  const stats = await attemptFileSystemCallTolerating({
    action: 'read the type of',
    path: place.linkPath,
    toleratedSystemCodes: ['ENOENT'],
    call: () => lstat(place.linkPath),
  });

  return stats.success ? { success: true, value: { kind: stats.value === null ? 'free' : 'taken' } } : stats;
};

// Never replaces what stands at the path, also not what came there since the caller looked. Creates the command folder
// where it is missing.
export const createCommandLink = async (params: {
  linkPath: string;
  targetPath: string;
}): Promise<BellResult<'created' | 'taken'>> =>
{
  const folderCreated = await createFolder({ folderPath: dirname(params.linkPath) });

  if (!folderCreated.success)
  {
    return folderCreated;
  }

  return attemptFileSystemCall({
    action: 'create the link',
    path: params.linkPath,
    call: async () =>
    {
      try
      {
        await symlink(params.targetPath, params.linkPath);

        return 'created';
      }
      catch (e)
      {
        if (getSystemErrorCode(e) === 'EEXIST')
        {
          return 'taken';
        }

        throw e;
      }
    },
  });
};

// Leads the own link to another file of the store in one step, so the command stands at every moment. No system call
// both compares and replaces, so what a person puts there between the look and the move is lost.
export const moveOwnCommandLink = async (
  place: CommandPlace,
  targetPath: string,
): Promise<BellResult<'moved' | OwnLinkMissing>> =>
{
  const state = await loadCommandPlaceState(place);

  if (!state.success)
  {
    return state;
  }

  if (state.value.kind !== 'own-link')
  {
    return { success: true, value: state.value.kind };
  }

  const saved = await saveLinkAtomically({
    linkPath: place.linkPath,
    temporaryLinkPath: join(dirname(place.linkPath), `.${place.name}.${randomUUID()}`),
    targetPath: targetPath,
  });

  return saved.success ? { success: true, value: 'moved' } : saved;
};

export const deleteOwnCommandLink = async (
  place: CommandPlace,
): Promise<BellResult<'deleted' | OwnLinkMissing>> =>
{
  const state = await loadCommandPlaceState(place);

  if (!state.success)
  {
    return state;
  }

  if (state.value.kind !== 'own-link')
  {
    return { success: true, value: state.value.kind };
  }

  const deleted = await attemptFileSystemCallTolerating({
    action: 'delete the link',
    path: place.linkPath,
    toleratedSystemCodes: ['ENOENT'],
    call: () => unlink(place.linkPath),
  });

  return deleted.success ? { success: true, value: 'deleted' } : deleted;
};

// The path of the command a shell in the current folder would run for the name, or null. An empty entry and a relative
// one count as that folder, so a name such a shell knows is never answered as unknown. As a shell does, it passes over
// what it cannot read.
export const findCommandPath = async (params: {
  name: ProgramName;
  pathVariable: string;
  currentFolderPath: string;
}): Promise<string | null> =>
{
  for (const entry of params.pathVariable.split(delimiter))
  {
    const candidatePath = resolve(params.currentFolderPath, entry, params.name);
    const stats = await attemptSystemCall(() => stat(candidatePath));

    if (stats.success && stats.value.isFile() && (stats.value.mode & EXECUTE_RIGHT_BITS) !== 0)
    {
      return candidatePath;
    }
  }

  return null;
};

// An empty entry and a relative one never count, since they lead to the folder only from some current folders.
export const isCommandFolderOnPath = (commandFolderPath: string, pathVariable: string): boolean =>
{
  return pathVariable.split(delimiter).some((entry) =>
  {
    return isAbsolute(entry) && resolve(entry) === resolve(commandFolderPath);
  });
};
