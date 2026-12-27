import type { Command } from '../command.ts';

export const updateGlobalCommand: Command<'update -g', null> = {
  run: () =>
  {
    throw new Error('Nothing updates the kept programs yet.');
  },
  blocks: () => [],
};
