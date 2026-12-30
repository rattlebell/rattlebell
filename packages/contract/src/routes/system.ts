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
      // The packages whose newest version is accepted. This count and the next one go by getVersionCheckState of
      // package-document.ts, and by getVersionPlatformCheckState until the registry closes the closedRoutePaths. A package
      // with no version never counts.
      acceptedPackageCount: z.number().int().min(0),
      // The packages whose newest version is pending; one whose answered check only runs again does not count. Until the
      // registry closes the closedRoutePaths, a version with no check at all counts too.
      pendingPackageCount: z.number().int().min(0),
      // The packages with at least one version whose state is published, whatever its platform checks answered: refused,
      // pending, and not checked ones count too. Never below acceptedPackageCount and pendingPackageCount together.
      submittedPackageCount: z.number().int().min(0),
      // The versions whose state in the index document is published, over all packages. A yanked version stays published
      // and counts; an unpublished one does not.
      publishedVersionCount: z.number().int().min(0),
      // Every download, as docs/downloads.md defines one, of every package since the registry began to count them, those
      // of CI included. The downloads of a version or package that was unpublished later stay in it, so the number never
      // falls.
      totalDownloadCount: downloadCountSchema,
      // The downloads in totalDownloadCount without those of CI, as far as the registry can tell them apart. For the days
      // before it could, docs/downloads.md has the rule.
      downloadCount: downloadCountSchema,
    }),
  },
} satisfies RouteGroup;
