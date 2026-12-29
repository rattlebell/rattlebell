import type { RegistryClient } from '@rattlebell/contract/client';
import type { BellResult } from '@rattlebell/contract/errors';

import type { CommandContext } from '../command.ts';

import { createRegistryClient } from '@rattlebell/contract/client';
import { DEFAULT_REGISTRY_URL } from '@rattlebell/contract/commands';
import { findRegistryOrigin } from '@rattlebell/contract/registry-origin';

// The origin of the registry, the one spelling under which credentials store its token.
export const parseRegistryUrl = (text: string): BellResult<string> =>
{
  const origin = findRegistryOrigin(text);

  if (origin === null)
  {
    return {
      success: false,
      error: {
        code: 'invalid-request',
        message: `The registry URL "${text}" is not an https URL.`,
        fix:
          `Pass the origin of the registry, such as --registry ${DEFAULT_REGISTRY_URL}, or set RATTLEBELL_REGISTRY to it. Plain http is taken only for localhost.`,
      },
    };
  }

  return { success: true, value: origin };
};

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
