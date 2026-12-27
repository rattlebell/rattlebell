import type { BellResult } from '@rattlebell/contract/errors';
import type { ProgramName } from '@rattlebell/contract/names';

import { collectEachResult } from '@rattlebell/contract/errors';

import type { CommandContext } from '../command.ts';
import type { CommandPlace } from '../lib/command-links.ts';
import type { KeptCommand } from '../lib/kept-programs.ts';

import { deleteOwnCommandLink } from '../lib/command-links.ts';

export const getCommandPlace = (
  context: CommandContext,
  command: Pick<KeptCommand, 'name' | 'path'>,
): CommandPlace =>
{
  return { programs: context.programs, name: command.name, linkPath: command.path };
};

export type DeletedCommandLinks = {
  // Also those whose link was gone already.
  removedCommands: ProgramName[];
  // Where something of others stands by now, which stays.
  leftPaths: string[];
};

export const deleteCommandLinks = async (
  context: CommandContext,
  commands: KeptCommand[],
): Promise<BellResult<DeletedCommandLinks>> =>
{
  const outcomes = await collectEachResult(commands, async (command) =>
  {
    const deleted = await deleteOwnCommandLink(getCommandPlace(context, command));

    return deleted.success
      ? { success: true, value: { command: command, isLeft: deleted.value === 'taken' } }
      : deleted;
  });

  return outcomes.success
    ? {
      success: true,
      value: {
        removedCommands: outcomes.value.filter(({ isLeft }) => !isLeft).map(({ command }) => command.name),
        leftPaths: outcomes.value.filter(({ isLeft }) => isLeft).map(({ command }) => command.path),
      },
    }
    : outcomes;
};
