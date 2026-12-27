import { z } from 'zod';

import { keywordQuerySchema } from '../keywords.ts';
import { PACKAGE_RANKING_OFFSET_MAX, PACKAGE_SEARCH_OFFSET_MAX } from '../limits.ts';
import { packageSearchTextSchema } from '../package-search.ts';
import { buildOffsetCursorSchema } from './offset-cursor.ts';
import { datedPackageListingSchema, packageListingPageSchema, packageListingSchema } from './packages.ts';

import type { RouteGroup } from './entry.ts';

// The packages stand with the best match first, at most PACKAGE_SEARCH_PAGE_SIZE.
const packageSearchResultSchema = packageListingPageSchema.extend({
  // Packages whose names resemble the text, at most SIMILAR_PACKAGE_MAX_COUNT and none of them in packages. Empty unless
  // hardly any package matched.
  similarPackages: z.array(packageListingSchema),
});

export type PackageSearchResult = z.infer<typeof packageSearchResultSchema>;

// In the order the website shows them.
export const packageRankings = ['stars', 'score', 'newest', 'weekly-downloads'] as const;

const packageRankingSchema = z.enum(packageRankings);

export type PackageRanking = z.infer<typeof packageRankingSchema>;

const packageRankingPageSchema = z.object({
  // At most PACKAGE_RANKING_PAGE_SIZE.
  packages: z.array(datedPackageListingSchema),
  nextCursor: z.string().nullable(),
});

export type PackageRankingPage = z.infer<typeof packageRankingPageSchema>;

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
  // Every package in one order, equal ones by name: the highest starCount first, the highest score first and those
  // without one last, the latest firstPublishedAt first, or the most weeklyDownloads first. With a keyword, only the
  // packages whose listing indexes it. Packages of every owner and of every check state appear, the examples too.
  rankPackages: {
    kind: 'json',
    method: 'GET',
    path: '/package-rankings',
    accepts: [],
    request: z.object({
      ranking: packageRankingSchema,
      keyword: keywordQuerySchema.nullable().default(null),
      cursor: buildOffsetCursorSchema(PACKAGE_RANKING_OFFSET_MAX).nullable().default(null),
    }),
    response: packageRankingPageSchema,
  },
} satisfies RouteGroup;
