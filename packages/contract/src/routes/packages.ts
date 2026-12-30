import { z } from 'zod';

import { archivePathSchema } from '../archive-paths.ts';
import { checkRunSchema, latestChecksSchema, versionCheckStateSchema } from '../checks.ts';
import { compilerKeySchema } from '../compilers.ts';
import { contractsDocumentReadingSchema } from '../contracts-document.ts';
import { indexDocumentSchema } from '../index-document.ts';
import { keywordQuerySchema, keywordSchema } from '../keywords.ts';
import { ARCHIVE_FILE_MAX_COUNT } from '../limits.ts';
import { packageNameSchema, scopeSchema } from '../names.ts';
import { packageDocumentSchema } from '../package-document.ts';
import { packageScoreReadingSchema, packageScoreSchema, packageScoreTenthsSchema } from '../package-scores.ts';
import {
  latestPlatformChecksSchema,
  platformCheckIdentitySchema,
  platformCheckSchema,
  platformCheckStateSchema,
} from '../platform-checks.ts';
import { versionCapabilitiesSchema } from '../version-capabilities.ts';
import { versionIdentitySchema } from '../version-identity.ts';
import { versionSchema } from '../versions.ts';
import { downloadCountSchema } from './downloads.ts';
import { buildOffsetCursorSchema } from './offset-cursor.ts';

import type { RouteGroup } from './entry.ts';

export const starCountSchema = z.number().int().min(0);

// The lists of packages in one generation of checks: the routes a bell up to 0.8.0 calls and the ones that replace them
// differ in the field of the check state, its name and its values, and in the fields only the new ones hold.
const buildPackageListSchemas = <TOwnFields extends z.ZodRawShape, TState extends z.ZodRawShape>(params: {
  // The check state of latestVersion for a reader without a pin, null exactly when latestVersion is null, and every
  // other field of this generation alone.
  ownFields: TOwnFields;
  // The check state for a list whose latestVersion is never null.
  state: TState;
}) =>
{
  const summarySchema = z.object({
    name: packageNameSchema,
    owner: scopeSchema,
    description: z.string(),
    // The newest version that is published and not yanked; null when there is none.
    latestVersion: versionSchema.nullable(),
    ...params.ownFields,
    updatedAt: z.iso.datetime(),
    // The weeklyDownloads of getPackageDownloads.
    weeklyDownloads: downloadCountSchema,
  });

  const datedSummarySchema = summarySchema.extend({
    // The earliest publishedAt over all versions of the package, the yanked and the unpublished ones included, so no
    // later change of a version moves the package.
    firstPublishedAt: z.iso.datetime(),
  });

  return {
    summary: summarySchema,
    datedSummary: datedSummarySchema,
    page: z.object({ packages: z.array(summarySchema), nextCursor: z.string().nullable() }),
    trending: z.object({
      // The most weeklyDownloads first. A package whose weeklyDownloads is 0 or whose latestVersion is null is absent.
      mostDownloaded: z.array(summarySchema.extend({
        latestVersion: versionSchema,
        ...params.state,
      })),
      // The latest firstPublishedAt first. A package whose latestVersion is null is listed too.
      newest: z.array(datedSummarySchema),
    }),
  };
};

// The state is what getVersionPlatformCheckState gives for the platform checks of the version, the newest toolchain
// first.
const platformCheckedListSchemas = buildPackageListSchemas({
  ownFields: { latestVersionPlatformCheckState: platformCheckStateSchema.nullable() },
  state: { latestVersionPlatformCheckState: platformCheckStateSchema },
});

/** @deprecated Replaced by PackageListing. */
export type PackageSummary = z.infer<typeof platformCheckedListSchemas.summary>;

/** @deprecated Replaced by TrendingPackageList. */
export type TrendingPackages = z.infer<typeof platformCheckedListSchemas.trending>;

// The state is what getVersionCheckState of package-document.ts gives for the version.
const packageListSchemas = buildPackageListSchemas({
  ownFields: {
    latestVersionCheckState: versionCheckStateSchema.nullable(),
    // The score of the newest version the platform accepted, which can be older than latestVersion; null without one,
    // and from a registry that sends no score.
    score: packageScoreSchema.nullable().default(null),
    // The same score in tenths; null too from a registry that sends none.
    scoreTenths: packageScoreTenthsSchema.nullable().default(null),
    // The keywords the registry indexes the package under, in the order of its manifest; empty from a registry that
    // sends none.
    keywords: z.array(keywordSchema).default([]),
    // The starCount of getPackageStars; null from a registry that sends none.
    starCount: starCountSchema.nullable().default(null),
    // The totalWeeklyDownloads of getPackageDownloads; null from a registry that sends none. No list is ordered by it.
    totalWeeklyDownloads: downloadCountSchema.nullable().default(null),
  },
  state: { latestVersionCheckState: versionCheckStateSchema },
});

export const packageListingSchema = packageListSchemas.summary;

export type PackageListing = z.infer<typeof packageListingSchema>;

export const datedPackageListingSchema = packageListSchemas.datedSummary;

export type DatedPackageListing = z.infer<typeof datedPackageListingSchema>;

export const packageListingPageSchema = packageListSchemas.page;

// The nextCursor of the page before; null for the first page.
export const packageListingCursorSchema = z.string().min(1).nullable().default(null);

/** @deprecated Replaced by PackageRankingPage. */
export type TrendingPackageList = z.infer<typeof packageListSchemas.trending>;

const packageSearchSchema = z.object({
  query: z.string().max(64).default(''),
  keyword: keywordQuerySchema.nullable().default(null),
  cursor: packageListingCursorSchema,
});

const versionFileSchema = z.object({
  // As the archive of the version names it, relative to the root of the package.
  path: z.string(),
  sizeBytes: z.number().int().min(0),
});

export type VersionFile = z.infer<typeof versionFileSchema>;

const versionFileContentSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('text'), text: z.string() }),
  // The registry answers no file larger than maxBytes; the tarball of the version holds it.
  z.object({ kind: z.literal('too-large'), maxBytes: z.number().int().positive() }),
  z.object({ kind: z.literal('not-utf8') }),
]);

export type VersionFileContent = z.infer<typeof versionFileContentSchema>;

const accountPackageSchema = packageListingSchema.pick({ name: true, latestVersion: true, description: true }).extend({
  // As the manifest behind the description names it; null when it names none.
  repository: z.string().nullable(),
});

export type AccountPackage = z.infer<typeof accountPackageSchema>;

export const packagesRoutes = {
  // The packages of every scope the account manages, by name, those with a flat name among them. isComplete is false
  // while the registry still prepares the list, which can then miss packages.
  listAccountPackages: {
    kind: 'json',
    method: 'GET',
    path: '/account/packages',
    accepts: ['session'],
    request: z.object({}),
    response: z.object({ isComplete: z.boolean(), packages: z.array(accountPackageSchema) }),
  },
  // Every reader of a package, the CLI and the website alike, reads it here.
  getPackageDocument: {
    kind: 'json',
    method: 'GET',
    path: '/packages/:name/document',
    accepts: [],
    request: z.object({ name: packageNameSchema }),
    response: packageDocumentSchema,
  },
  /** @deprecated Replaced by getPackageDocument. */
  getIndexDocument: {
    kind: 'json',
    method: 'GET',
    path: '/packages/:name/index',
    accepts: [],
    request: z.object({ name: packageNameSchema }),
    response: indexDocumentSchema,
  },
  // The packages whose name starts with the query, by name; all of them for an empty query. With a keyword, only the
  // packages whose listing indexes it.
  searchPackages: {
    kind: 'json',
    method: 'GET',
    path: '/search',
    accepts: [],
    request: packageSearchSchema,
    response: packageListingPageSchema,
  },
  /** @deprecated Replaced by searchPackages. */
  listPackages: {
    kind: 'json',
    method: 'GET',
    path: '/packages',
    accepts: [],
    request: packageSearchSchema,
    response: platformCheckedListSchemas.page,
  },
  // The score of the newest version the platform accepted, with the levels behind it; not-found when the registry holds
  // no package of that name.
  getPackageScore: {
    kind: 'json',
    method: 'GET',
    path: '/packages/:name/score',
    accepts: [],
    request: z.object({ name: packageNameSchema }),
    response: packageScoreReadingSchema,
  },
  // At most TRENDING_PACKAGE_MAX_COUNT packages in each list, equal ones by name. Packages of every owner and of every
  // check state appear, the examples too; a reader that shows fewer picks them itself.
  /** @deprecated Replaced by rankPackages. */
  getTrendingPackageList: {
    kind: 'json',
    method: 'GET',
    path: '/trending-packages',
    accepts: [],
    request: z.object({}),
    response: packageListSchemas.trending,
  },
  /** @deprecated Replaced by getTrendingPackageList. */
  getTrendingPackages: {
    kind: 'json',
    method: 'GET',
    path: '/trending',
    accepts: [],
    request: z.object({}),
    response: platformCheckedListSchemas.trending,
  },
  // The files of a published version, in the order of its archive, one page at a time; folders follow from the paths.
  listVersionFiles: {
    kind: 'json',
    method: 'GET',
    path: '/packages/:name/versions/:version/files',
    accepts: [],
    request: versionIdentitySchema.extend({
      // By the order of the files in the archive, whose last index is the highest offset.
      cursor: buildOffsetCursorSchema(ARCHIVE_FILE_MAX_COUNT - 1).nullable().default(null),
    }),
    response: z.object({ files: z.array(versionFileSchema), nextCursor: z.string().nullable() }),
  },
  // One file of a published version, by its path exactly as listVersionFiles names it.
  getVersionFile: {
    kind: 'json',
    method: 'GET',
    path: '/packages/:name/versions/:version/file',
    accepts: [],
    request: versionIdentitySchema.extend({ path: archivePathSchema }),
    response: versionFileSchema.extend({ content: versionFileContentSchema }),
  },
  // What the functions of a published version promise, and what Rattle proved or refuted of them, by the check that
  // findCountingCheck of package-document.ts gives without a pin. The answer comes whole, within
  // CONTRACTS_DOCUMENT_MAX_BYTES; not-found for each version listVersionFiles answers it for.
  getContractsDocument: {
    kind: 'json',
    method: 'GET',
    path: '/packages/:name/versions/:version/contracts',
    accepts: [],
    request: versionIdentitySchema,
    response: contractsDocumentReadingSchema,
  },
  // What a published version may do, read with the compiler of the check findCountingCheck of package-document.ts gives
  // without a pin, and with one of its acceptedCombinations or, where it has none, such as a refused one, with the
  // dependencies of its run. not-found for each version listVersionFiles answers it for.
  getVersionCapabilities: {
    kind: 'json',
    method: 'GET',
    path: '/packages/:name/versions/:version/capabilities',
    accepts: [],
    request: versionIdentitySchema,
    response: versionCapabilitiesSchema,
  },
  // The latest run of the check of a version with one compiler, which can differ from what the package document says of
  // it; not-found when the version has no check with that compiler.
  getCheckRun: {
    kind: 'json',
    method: 'GET',
    path: '/packages/:name/versions/:version/checks/:compiler',
    accepts: [],
    request: versionIdentitySchema.extend({ compiler: compilerKeySchema }),
    response: checkRunSchema,
  },
  // The first checks that finished last over all packages, whatever their answer, and the checks that run now, at most
  // LATEST_PLATFORM_CHECK_MAX_COUNT in each list. Packages of every owner appear, the examples too.
  getLatestChecks: {
    kind: 'json',
    method: 'GET',
    path: '/checks/latest',
    accepts: [],
    request: z.object({}),
    response: latestChecksSchema,
  },
  // The latest run of the platform check of a version under one toolchain, whose state can differ from the one its entry
  // in the index document names; not-found when the version has no check under that toolchain. The target goes into
  // the query, since a released checker calls the path without one.
  /** @deprecated Replaced by getCheckRun. */
  getPlatformCheck: {
    kind: 'json',
    method: 'GET',
    path: '/packages/:name/versions/:version/platform-checks/:rattle',
    accepts: [],
    request: platformCheckIdentitySchema,
    response: platformCheckSchema,
  },
  /** @deprecated Replaced by getLatestChecks. */
  getLatestPlatformChecks: {
    kind: 'json',
    method: 'GET',
    path: '/platform-checks/latest',
    accepts: [],
    request: z.object({}),
    response: latestPlatformChecksSchema,
  },
} satisfies RouteGroup;
