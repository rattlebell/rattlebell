import { z } from 'zod';

import { contractsDocumentSchema, findingStatementSchema } from '../contracts-document.ts';
import { functionSearchScopes, functionSearchTextSchema, functionTypeTextSchema } from '../function-search.ts';
import { keywordQuerySchema } from '../keywords.ts';
import { buildKnownListSchema } from '../known-values.ts';
import { FUNCTION_SEARCH_OFFSET_MAX, PACKAGE_RANKING_OFFSET_MAX, PACKAGE_SEARCH_OFFSET_MAX } from '../limits.ts';
import { packageRankings, packageSearchTextSchema } from '../package-search.ts';
import { versionSchema } from '../versions.ts';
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

export { packageRankings };

const packageRankingSchema = z.enum(packageRankings);

export type PackageRanking = z.infer<typeof packageRankingSchema>;

const packageRankingPageSchema = z.object({
  // At most PACKAGE_RANKING_PAGE_SIZE.
  packages: z.array(datedPackageListingSchema),
  nextCursor: z.string().nullable(),
});

export type PackageRankingPage = z.infer<typeof packageRankingPageSchema>;

const documentFunctionSchema = contractsDocumentSchema.shape.functions.element;

export const foundClauseSchema = documentFunctionSchema.shape.clauses.element.pick({
  keyword: true,
  name: true,
  text: true,
});

export type FoundClause = z.infer<typeof foundClauseSchema>;

const statedContractShape = {
  clauseCount: z.number().int().positive(),
  // The ones that hold the most words of the query first, then in the order of the source, at most
  // FOUND_CLAUSE_MAX_COUNT.
  clauses: z.array(foundClauseSchema),
};

const foundContractSchema = z.discriminatedUnion('standing', [
  // The function states no clause.
  z.object({ standing: z.literal('none') }),
  // Rattle proved every clause.
  z.object({ standing: z.literal('proved'), ...statedContractShape }),
  // It stands in a trait. Rattle proves the clauses for each implementation, and the document does not say whether the
  // trait gives the function a body.
  z.object({ standing: z.literal('declared'), ...statedContractShape }),
  // Its body is of another language, so a proof takes its clauses on trust.
  z.object({ standing: z.literal('on-trust'), ...statedContractShape }),
]);

export type FoundContract = z.infer<typeof foundContractSchema>;

// Every text comes from a package, and a long one is cut and ends in an ellipsis.
export const foundFunctionSchema = documentFunctionSchema.pick({
  compilerPath: true,
  path: true,
  name: true,
  place: true,
  signature: true,
  docComment: true,
  isComplete: true,
}).extend({
  package: packageListingSchema.pick({ name: true, latestVersion: true, latestVersionCheckState: true }).extend({
    isLatestVersionDeprecated: z.boolean(),
  }),
  // The one the function is of: the newest that can be installed and has a contracts document. It is older than
  // latestVersion until the registry has read the contracts of that one.
  version: versionSchema,
  contract: foundContractSchema,
  // The claims Rattle decided, without a counterexample, which the contracts document holds, and as there without the
  // ones whose claim or state this reader does not know.
  findings: buildKnownListSchema({ entry: findingStatementSchema, marker: findingStatementSchema }),
});

export type FoundFunction = z.infer<typeof foundFunctionSchema>;

const functionSearchPageSchema = z.object({
  // The best match first, at most FUNCTION_SEARCH_PAGE_SIZE.
  functions: z.array(foundFunctionSchema),
  // Whether something asked for stands in more places than one search reads, so a match can be missing.
  isPartial: z.boolean(),
  nextCursor: z.string().nullable(),
});

export type FunctionSearchPage = z.infer<typeof functionSearchPageSchema>;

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
  // The functions of the public packages that hold every word of the query and every type asked for, by the text of
  // their contracts, their names, their signatures, and their documentation comments. It compares texts and decides
  // nothing about what a contract implies. A word matches the start of a name or of a part of one, so sorted finds
  // is_sorted. A type matches from the start of any of its tokens on, and _ stands for any type: &[_] finds every slice
  // taken by reference.
  findFunctions: {
    kind: 'json',
    method: 'GET',
    path: '/function-search',
    accepts: [],
    maxAgeSeconds: 60,
    request: z.object({
      query: functionSearchTextSchema.nullable().default(null),
      // Of a parameter.
      takes: functionTypeTextSchema.nullable().default(null),
      // Of the result.
      returns: functionTypeTextSchema.nullable().default(null),
      within: z.enum(functionSearchScopes).default('function'),
      cursor: buildOffsetCursorSchema(FUNCTION_SEARCH_OFFSET_MAX).nullable().default(null),
    }).refine(
      (request) => request.query !== null || request.takes !== null || request.returns !== null,
      'neither a query nor a type',
    ),
    response: functionSearchPageSchema,
  },
} satisfies RouteGroup;
