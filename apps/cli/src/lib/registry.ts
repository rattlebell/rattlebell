import type { RegistryClient } from '@rattlebell/contract/client';

import type { CommandContext } from '../command.ts';

import { createRegistryClient } from '@rattlebell/contract/client';
import { DEFAULT_REGISTRY_URL } from '@rattlebell/contract/commands';

// The value of --registry a further call needs to reach the registry of this one; null where it takes the default one by
// itself.
export const findRegistryOption = (context: Pick<CommandContext, 'registryUrl' | 'env'>): string | null =>
{
  return context.registryUrl === DEFAULT_REGISTRY_URL && context.env['RATTLEBELL_REGISTRY'] === undefined
    ? null
    : context.registryUrl;
};

export const buildRegistryClient = (
  context: Pick<CommandContext, 'registryUrl' | 'fetch'>,
  token: string | null,
): RegistryClient =>
{
  return createRegistryClient({ baseUrl: context.registryUrl, fetch: context.fetch, token: token });
};
