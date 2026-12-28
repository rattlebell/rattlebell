import type { Command } from '../command.ts';

import { buildNetworkRequiredError } from '../lib/offline.ts';

export const fetchCommand: Command<'fetch', null> = {
  run: () =>
  {
    return Promise.resolve({ success: false, error: buildNetworkRequiredError() });
  },
  blocks: () => [],
};
