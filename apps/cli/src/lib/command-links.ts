import { access, constants, stat, symlink } from 'node:fs/promises';
import path, { delimiter, dirname, resolve } from 'node:path';

import type { BellResult } from '@rattlebell/contract/errors';
import type { ProgramName } from '@rattlebell/contract/names';

import type { ProgramStore } from './program-store.ts';

import { attemptSystemCall } from '@rattlebell/contract/system-call';

import {
  attemptFileSystemCallTolerating,
  createFolder,
  deleteEntry,
  loadEntryStats,
  loadLinkTarget,
  saveLink,
} from './file-system.ts';
import { listAbsolutePathFolders } from './process-environment.ts';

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

  const stats = await loadEntryStats(place.linkPath);

  return stats.success ? { success: true, value: { kind: stats.value === null ? 'free' : 'taken' } } : stats;
};

type CommandLinkPlacement = 'placed' | 'taken';

// Never replaces what came to the free place since the look. Creates the command folder where it is missing.
const createCommandLink = async (
  linkPath: string,
  targetPath: string,
): Promise<BellResult<CommandLinkPlacement>> =>
{
  const folderCreated = await createFolder({ folderPath: dirname(linkPath) });

  if (!folderCreated.success)
  {
    return folderCreated;
  }

  const created = await attemptFileSystemCallTolerating({
    action: 'create the link',
    path: linkPath,
    toleratedSystemCodes: ['EEXIST'],
    call: async () =>
    {
      await symlink(targetPath, linkPath);

      return 'placed' as const;
    },
  });

  return created.success ? { success: true, value: created.value ?? 'taken' } : created;
};

// Makes the place hold a link to the file, unless something of others stands there.
export const placeCommandLink = async (
  place: CommandPlace,
  targetPath: string,
): Promise<BellResult<CommandLinkPlacement>> =>
{
  const state = await loadCommandPlaceState(place);

  if (!state.success)
  {
    return state;
  }

  switch (state.value.kind)
  {
    case 'taken':
      return { success: true, value: 'taken' };
    case 'own-link':
    {
      // No system call both compares and replaces, so what a person puts there between the look and the move is lost.
      const saved = await saveLink({ linkPath: place.linkPath, targetPath: targetPath });

      return saved.success ? { success: true, value: 'placed' } : saved;
    }
    case 'free':
      return createCommandLink(place.linkPath, targetPath);
  }
};

export const deleteOwnCommandLink = async (
  place: CommandPlace,
): Promise<BellResult<'deleted' | 'free' | 'taken'>> =>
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

  const deleted = await deleteEntry({ action: 'delete the link', path: place.linkPath });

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

    if (!stats.success || !stats.value.isFile())
    {
      continue;
    }

    // On Unix a group execute bit alone gives the owner no permission. Windows treats X_OK as an existence check.
    const executable = process.platform === 'win32'
      ? (stats.value.mode & EXECUTE_RIGHT_BITS) !== 0
      : (await attemptSystemCall(() => access(candidatePath, constants.X_OK))).success;

    if (executable)
    {
      return candidatePath;
    }
  }

  return null;
};

export const isCommandFolderOnPath = (commandFolderPath: string, pathVariable: string): boolean =>
{
  return listAbsolutePathFolders(pathVariable, path).some((folderPath) =>
  {
    return resolve(folderPath) === resolve(commandFolderPath);
  });
};
