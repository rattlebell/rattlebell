import { z } from 'zod';

import { packageNameSchema } from '../names.ts';
import { packageListingCursorSchema, packageListingPageSchema, starCountSchema } from './packages.ts';

import type { RouteGroup } from './entry.ts';

// A reader knows the stars of a package as its bells. The routes and their fields keep the older word, because released
// clients call them.

// The star of the account that asks, and the count over every account. No answer names another account that gave one.
const ownPackageStarSchema = z.object({
  isStarred: z.boolean(),
  starCount: starCountSchema,
});

export type OwnPackageStar = z.infer<typeof ownPackageStarSchema>;

export const starsRoutes = {
  // How many accounts star the package now, whenever they gave the star; not-found when the registry holds no package of
  // that name, as on every route of a star below.
  getPackageStars: {
    kind: 'json',
    method: 'GET',
    path: '/packages/:name/stars',
    accepts: [],
    request: z.object({ name: packageNameSchema }),
    response: z.object({ starCount: starCountSchema }),
  },
  getOwnPackageStar: {
    kind: 'json',
    method: 'GET',
    path: '/packages/:name/star',
    accepts: ['session'],
    request: z.object({ name: packageNameSchema }),
    response: ownPackageStarSchema,
  },
  // An account gives a package one star at most: starring it again changes nothing and answers the same.
  starPackage: {
    kind: 'json',
    method: 'POST',
    path: '/packages/:name/star',
    accepts: ['session'],
    request: z.object({ name: packageNameSchema }),
    response: ownPackageStarSchema,
  },
  // Taking back a star the account did not give changes nothing and answers the same.
  unstarPackage: {
    kind: 'json',
    method: 'DELETE',
    path: '/packages/:name/star',
    accepts: ['session'],
    request: z.object({ name: packageNameSchema }),
    response: ownPackageStarSchema,
  },
  // The packages the account of the session starred, by name, in the pages of searchPackages.
  listStarredPackages: {
    kind: 'json',
    method: 'GET',
    path: '/account/starred-packages',
    accepts: ['session'],
    request: z.object({ cursor: packageListingCursorSchema }),
    response: packageListingPageSchema,
  },
} satisfies RouteGroup;
