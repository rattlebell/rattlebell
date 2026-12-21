import type { RegistryClient } from '@rattlebell/contract/client';
import type { BellResult } from '@rattlebell/contract/errors';

import type { CommandContext } from '../command.ts';

import { Readable } from 'node:stream';

import { createRegistryClient } from '@rattlebell/contract/client';
import { DEFAULT_REGISTRY_URL } from '@rattlebell/contract/commands';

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

export const buildRegistryClient = (
  context: Pick<CommandContext, 'registryUrl' | 'fetch'>,
  token: string | null,
): RegistryClient =>
{
  return createRegistryClient({ baseUrl: context.registryUrl, fetch: context.fetch, token: token });
};

// The archive a registry response carries, as a stream; archiveText names the archive, such as "the toolchain of
// Rattle <rattle> for <target>".
export const toArchiveStream = (params: {
  response: Response;
  archiveText: string;
}): BellResult<Readable> =>
{
  if (params.response.body === null)
  {
    return {
      success: false,
      error: {
        code: 'internal',
        message: `The registry answered ${params.archiveText} without a body.`,
        fix:
          `Run the command again. When the registry keeps answering ${params.archiveText} without a body, report it to the maintainers of the registry.`,
      },
    };
  }

  return { success: true, value: Readable.fromWeb(params.response.body) };
};
