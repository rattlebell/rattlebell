import { createRegistryClient } from '@rattlebell/contract/client';
import { PRODUCTION_ORIGIN } from '@rattlebell/contract/site';

import { findNewestProvingToolchainPin } from '../resolve/toolchain-lock.ts';
import { getSpecValue } from './bell-result.ts';

// The real projects share the release that bell new would pick. Listing it downloads neither archive.
export const loadSpecPublicToolchain = async () =>
{
  const registry = createRegistryClient({ baseUrl: PRODUCTION_ORIGIN, fetch: fetch, token: null });
  const { toolchains } = getSpecValue(await registry.toolchains.getToolchainList({}));
  const pin = findNewestProvingToolchainPin(toolchains);

  if (pin === null)
  {
    throw new Error('The public registry lists no toolchain that proves.');
  }

  return { pin: pin, toolchains: toolchains };
};
