import type { Command } from '../command.ts';

export const addGlobalCommand: Command<'add -g', null> = {
  run: () =>
  {
    throw new Error('Nothing keeps a program yet.');
  },
  blocks: () => [],
};
