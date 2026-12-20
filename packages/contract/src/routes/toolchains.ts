import { z } from 'zod';

import { toolchainIndexDocumentSchema } from '../toolchains.ts';

import type { RouteGroup } from './entry.ts';

export const toolchainsRoutes = {
  // Every reader of the toolchains, the CLI and the website alike, reads them here.
  listToolchains: {
    kind: 'json',
    method: 'GET',
    path: '/toolchains',
    accepts: [],
    request: z.object({}),
    response: toolchainIndexDocumentSchema,
  },
} satisfies RouteGroup;
