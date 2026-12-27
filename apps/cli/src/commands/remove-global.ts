import type { Command } from '../command.ts';

export const removeGlobalCommand: Command<'remove -g', null> = {
  run: () =>
  {
    throw new Error('Nothing removes a kept program yet.');
  },
  blocks: () => [],
};
