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
  // The figures the registry counts itself, so no client walks a list for them; a new figure is a new field.
  getRegistryFigures: {
    kind: 'json',
    method: 'GET',
    path: '/figures',
    accepts: [],
    request: z.object({}),
    response: z.object({
      // The packages whose latestVersionPlatformCheckState of listPackages is accepted: the newest toolchain that
      // answered for their newest version accepted it. A package with no version never counts.
      acceptedPackageCount: z.number().int().min(0),
    }),
  },
} satisfies RouteGroup;
