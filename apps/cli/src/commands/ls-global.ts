import type { Command } from '../command.ts';

export const lsGlobalCommand: Command<'ls -g', null> = {
  run: () =>
  {
    throw new Error('Nothing lists the kept programs yet.');
  },
  blocks: () => [],
};
