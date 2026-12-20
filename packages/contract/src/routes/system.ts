import { z } from 'zod';

import type { RouteGroup } from './entry.ts';

export const systemRoutes = {
  getHealth: {
    kind: 'json',
    method: 'GET',
    path: '/health',
    accepts: [],
    request: z.object({}),
    response: z.object({ ok: z.literal(true) }),
  },
} satisfies RouteGroup;
