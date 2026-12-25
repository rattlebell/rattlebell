import { z } from 'zod';

import { toolchainListSchema } from '../listed-toolchains.ts';
import { toolchainIndexDocumentSchema } from '../toolchains.ts';

import type { RouteGroup } from './entry.ts';

export const toolchainsRoutes = {
  // Every reader of the toolchains, the CLI and the website alike, reads them here.
  getToolchainList: {
    kind: 'json',
    method: 'GET',
    path: '/toolchain-list',
    accepts: [],
    request: z.object({}),
    response: toolchainListSchema,
  },
  /** @deprecated Replaced by getToolchainList. */
  listToolchains: {
    kind: 'json',
    method: 'GET',
    path: '/toolchains',
    accepts: [],
    request: z.object({}),
    response: toolchainIndexDocumentSchema,
  },
} satisfies RouteGroup;
