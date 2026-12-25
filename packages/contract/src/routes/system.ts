import { z } from 'zod';

import { downloadCountSchema } from './downloads.ts';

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
      // The packages whose latestVersionPlatformCheckState in the package lists is accepted: the newest compiler that
      // answered for their newest version accepted it. A package with no version never counts.
      acceptedPackageCount: z.number().int().min(0),
      // The packages whose newest version is pending by getVersionPlatformCheckState, so a version with no check
      // counts until the registry closes the old routes. From then on getVersionCheckState of package-document.ts
      // calls such a version not-checked, so it no longer counts.
      pendingPackageCount: z.number().int().min(0),
      // The packages with at least one version whose state is published, whatever its platform checks answered: refused,
      // pending, and not checked ones count too. Never below acceptedPackageCount and pendingPackageCount together.
      submittedPackageCount: z.number().int().min(0),
      // The versions whose state in the index document is published, over all packages. A yanked version stays published
      // and counts; an unpublished one does not.
      publishedVersionCount: z.number().int().min(0),
      // Every download, as getPackageDownloads defines one, of every package since the registry began to count them. The
      // downloads of a version or package that was unpublished later stay in it, so the number never falls.
      totalDownloadCount: downloadCountSchema,
    }),
  },
} satisfies RouteGroup;
