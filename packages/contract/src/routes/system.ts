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
      // The packages with at least one version whose state is published, whatever its platform checks answered: refused,
      // pending, and not checked ones count too. Never below acceptedPackageCount.
      submittedPackageCount: z.number().int().min(0),
      // The versions whose state in the index document is published, over all packages. A yanked version stays published
      // and counts; an unpublished one does not.
      publishedVersionCount: z.number().int().min(0),
    }),
  },
} satisfies RouteGroup;
