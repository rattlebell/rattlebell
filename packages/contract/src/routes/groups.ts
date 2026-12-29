import type { RouteGroup } from './entry.ts';

import { advisoriesRoutes } from './advisories.ts';
import { authRoutes } from './auth.ts';
import { downloadsRoutes } from './downloads.ts';
import { membersRoutes } from './members.ts';
import { organizationsRoutes } from './organizations.ts';
import { packagesRoutes } from './packages.ts';
import { publishRoutes } from './publish.ts';
import { searchRoutes } from './search.ts';
import { starsRoutes } from './stars.ts';
import { systemRoutes } from './system.ts';
import { tokensRoutes } from './tokens.ts';
import { toolchainsRoutes } from './toolchains.ts';
import { trustedPublishingRoutes } from './trusted-publishing.ts';

// Every route group of the API by its name, in the order the API registers them; the client and the API derive their
// groups from this table.
export const routeGroups = {
  system: systemRoutes,
  auth: authRoutes,
  tokens: tokensRoutes,
  packages: packagesRoutes,
  search: searchRoutes,
  publish: publishRoutes,
  advisories: advisoriesRoutes,
  downloads: downloadsRoutes,
  stars: starsRoutes,
  toolchains: toolchainsRoutes,
  trustedPublishing: trustedPublishingRoutes,
  organizations: organizationsRoutes,
  members: membersRoutes,
} as const satisfies Record<string, RouteGroup>;

export type RouteGroups = typeof routeGroups;
