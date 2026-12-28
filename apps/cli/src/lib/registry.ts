import type { RegistryClient } from '@rattlebell/contract/client';
import type { BellResult } from '@rattlebell/contract/errors';

import type { CommandContext } from '../command.ts';

import { createRegistryClient } from '@rattlebell/contract/client';
import { DEFAULT_REGISTRY_URL } from '@rattlebell/contract/commands';

import { listOptionWords } from './shell-arguments.ts';

// A token travels in clear over http, so http stands only for a registry on this machine.
const LOOPBACK_HOSTNAMES = ['localhost', '127.0.0.1', '[::1]'];

// The origin of the registry, the one spelling under which credentials store its token.
export const parseRegistryUrl = (text: string): BellResult<string> =>
{
  const url = URL.parse(text);
  const secure = url !== null
    && (url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK_HOSTNAMES.includes(url.hostname)));

  if (url === null || !secure)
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

  return { success: true, value: url.origin };
};

// The value of --registry a further call needs to reach the registry of this one; null where it takes the default one by
// itself.
export const findRegistryOption = (context: Pick<CommandContext, 'registryUrl' | 'env'>): string | null =>
{
  return context.registryUrl === DEFAULT_REGISTRY_URL && context.env['RATTLEBELL_REGISTRY'] === undefined
    ? null
    : context.registryUrl;
};

export const listRegistryOptionWords = (context: Pick<CommandContext, 'registryUrl' | 'env'>): string[] =>
{
  return listOptionWords({ registry: findRegistryOption(context) });
};

export const buildRegistryClient = (
  context: Pick<CommandContext, 'registryUrl' | 'fetch'>,
  token: string | null,
): RegistryClient =>
{
  return createRegistryClient({ baseUrl: context.registryUrl, fetch: context.fetch, token: token });
};
