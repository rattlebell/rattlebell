import type { RegistryClient } from '@rattlebell/contract/client';

import { createRegistryClient } from '@rattlebell/contract/client';

// Holds no group that reads a package, since this client would ask the public routes for a private one.
export type TokenClient = Pick<RegistryClient, 'auth' | 'tokens' | 'publish'>;

// A client for calls that carry another token than the run, such as the one a login just got.
export const openTokenClient = (params: {
  registryUrl: string;
  fetch: typeof fetch;
  token: string;
}): TokenClient =>
{
  return createRegistryClient({ baseUrl: params.registryUrl, fetch: params.fetch, token: params.token });
};
