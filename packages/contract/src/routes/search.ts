import { z } from 'zod';

import { keywordQuerySchema } from '../keywords.ts';
import { PACKAGE_SEARCH_OFFSET_MAX } from '../limits.ts';
import { packageSearchTextSchema } from '../package-search.ts';
import { buildOffsetCursorSchema } from './offset-cursor.ts';
import { packageListingSchema } from './packages.ts';

import type { RouteGroup } from './entry.ts';

const packageSearchResultSchema = z.object({
  // The best match first, at most PACKAGE_SEARCH_PAGE_SIZE.
  packages: z.array(packageListingSchema),
  // Packages whose names resemble the text, at most SIMILAR_PACKAGE_MAX_COUNT and none of them in packages. Empty unless
  // hardly any package matched.
  similarPackages: z.array(packageListingSchema),
  nextCursor: z.string().nullable(),
});

export type PackageSearchResult = z.infer<typeof packageSearchResultSchema>;

export const searchRoutes = {
  // The packages in which every word of the query starts a word of the name, a keyword, the owner, or a word of the
  // description, the closest match first; with a keyword, only those of them whose listing indexes it. searchPackages
  // lists the packages by name instead.
  findPackages: {
    kind: 'json',
    method: 'GET',
    path: '/package-search',
    accepts: [],
    // Every key a reader types asks once, and a key they take back asks nobody.
    maxAgeSeconds: 60,
    request: z.object({
      query: packageSearchTextSchema,
      keyword: keywordQuerySchema.nullable().default(null),
      cursor: buildOffsetCursorSchema(PACKAGE_SEARCH_OFFSET_MAX).nullable().default(null),
    }),
    response: packageSearchResultSchema,
  },
} satisfies RouteGroup;
