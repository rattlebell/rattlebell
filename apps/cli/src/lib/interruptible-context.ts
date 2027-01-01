import { buildEndingFetch } from '@rattlebell/contract/bound-fetch';

import type { CommandContext } from '../command.ts';

import { openRegistryAccess } from './registry-access.ts';

export type InterruptibleContext = {
  context: CommandContext;
  // Its abort ends every request the context sent, and none goes out after it.
  interrupt: AbortController;
};

// For a command that ends its downloads at an interrupt and still answers with what it knows by then. Every loader of the
// run is built from this context, or its requests outlast the interrupt.
export const buildInterruptibleContext = (context: CommandContext): InterruptibleContext =>
{
  const interrupt = new AbortController();

  // A run offline sends no request.
  if (context.offline !== null)
  {
    return { context: context, interrupt: interrupt };
  }

  const access = openRegistryAccess({
    registryUrl: context.registryUrl,
    registryReading: context.registryReading,
    fetch: buildEndingFetch(context.fetch, interrupt.signal),
    now: context.now,
    report: context.report,
    storeFolderPath: context.store.rootFolderPath,
    isOffline: false,
  });

  return { context: { ...context, ...access }, interrupt: interrupt };
};
