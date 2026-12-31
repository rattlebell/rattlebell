import type { CommandContext } from '../command.ts';

import { DEFAULT_REGISTRY_URL } from '@rattlebell/contract/commands';

// The value of --registry a further call needs to reach the registry of this one; null where it takes the default one by
// itself.
export const findRegistryOption = (context: Pick<CommandContext, 'registryUrl' | 'env'>): string | null =>
{
  return context.registryUrl === DEFAULT_REGISTRY_URL && context.env['RATTLEBELL_REGISTRY'] === undefined
    ? null
    : context.registryUrl;
};

// The call that logs in at the registry of this one.
export const formatLoginCall = (context: Pick<CommandContext, 'registryUrl' | 'env'>): string =>
{
  const registry = findRegistryOption(context);

  return registry === null ? 'bell login' : `bell login --registry ${registry}`;
};
