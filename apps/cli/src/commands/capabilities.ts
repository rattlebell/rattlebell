import type { Command } from '../command.ts';
import type { CapabilitiesResult } from '../resolve/capabilities/capability-list.ts';

import { listCapabilitiesBlocks } from '../output/capability-blocks.ts';

export const capabilitiesCommand: Command<'capabilities', CapabilitiesResult> = {
  run: () =>
  {
    throw new Error('Not built yet.');
  },
  blocks: listCapabilitiesBlocks,
};
