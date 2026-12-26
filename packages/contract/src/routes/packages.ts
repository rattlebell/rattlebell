import { z } from 'zod';

import { archivePathSchema } from '../archive-paths.ts';
import { checkRunSchema, latestChecksSchema, versionCheckStateSchema } from '../checks.ts';
import { compilerKeySchema } from '../compilers.ts';
import { indexDocumentSchema } from '../index-document.ts';
import { keywordQuerySchema } from '../keywords.ts';
import { ARCHIVE_FILE_MAX_COUNT } from '../limits.ts';
import { packageNameSchema, scopeSchema } from '../names.ts';
import { packageDocumentSchema } from '../package-document.ts';
import {
  latestPlatformChecksSchema,
  platformCheckIdentitySchema,
  platformCheckSchema,
  platformCheckStateSchema,
} from '../platform-checks.ts';
import { versionSchema } from '../versions.ts';
import { downloadCountSchema } from './downloads.ts';

import type { RouteGroup } from './entry.ts';

// The lists of packages in one generation of checks: the routes a bell up to 0.8.0 calls and the ones that replace them
// differ in the field of the check state alone, its name and its values.
const buildPackageListSchemas = <TNullableState extends z.ZodRawShape, TState extends z.ZodRawShape>(params: {
  nullableState: TNullableState;
  // The same field for a list whose latestVersion is never null.
  state: TState;
}) =>
{
  const summarySchema = z.object({
    name: packageNameSchema,
    owner: scopeSchema,
    description: z.string(),
    // The newest version that is published and not yanked; null when there is none.
    latestVersion: versionSchema.nullable(),
    // The state of latestVersion for a reader without a pin; null exactly when latestVersion is null.
    ...params.nullableState,
    updatedAt: z.iso.datetime(),
    // The weeklyDownloads of getPackageDownloads.
    weeklyDownloads: downloadCountSchema,
  });

  return {
    summary: summarySchema,
    page: z.object({ packages: z.array(summarySchema), nextCursor: z.string().nullable() }),
    trending: z.object({
      // The most weeklyDownloads first. A package whose weeklyDownloads is 0 or whose latestVersion is null is absent.
      mostDownloaded: z.array(summarySchema.extend({
        latestVersion: versionSchema,
        ...params.state,
      })),
      // The latest firstPublishedAt first. A package whose latestVersion is null is listed too.
      newest: z.array(summarySchema.extend({
        // The earliest publishedAt over all versions of the package, the yanked and the unpublished ones included, so
        // no later change of a version moves the package.
        firstPublishedAt: z.iso.datetime(),
      })),
    }),
  };
};

// The state is what getVersionPlatformCheckState gives for the platform checks of the version, the newest toolchain
// first.
const platformCheckedListSchemas = buildPackageListSchemas({
  nullableState: { latestVersionPlatformCheckState: platformCheckStateSchema.nullable() },
  state: { latestVersionPlatformCheckState: platformCheckStateSchema },
});

/** @deprecated Replaced by PackageListing. */
export type PackageSummary = z.infer<typeof platformCheckedListSchemas.summary>;

/** @deprecated Replaced by TrendingPackageList. */
export type TrendingPackages = z.infer<typeof platformCheckedListSchemas.trending>;

// The state is what getVersionCheckState of package-document.ts gives for the version.
const packageListSchemas = buildPackageListSchemas({
  nullableState: { latestVersionCheckState: versionCheckStateSchema.nullable() },
  state: { latestVersionCheckState: versionCheckStateSchema },
});

export type PackageListing = z.infer<typeof packageListSchemas.summary>;

export type TrendingPackageList = z.infer<typeof packageListSchemas.trending>;

const packageSearchSchema = z.object({
  query: z.string().max(64).default(''),
  keyword: keywordQuerySchema.nullable().default(null),
  cursor: z.string().min(1).nullable().default(null),
});

const versionFileSchema = z.object({
  // As the archive of the version names it, relative to the root of the package.
  path: z.string(),
  sizeBytes: z.number().int().min(0),
});

export type VersionFile = z.infer<typeof versionFileSchema>;

// The index of the next file in the order of the archive, as the nextCursor of the page before gave it; an archive
// holds at most ARCHIVE_FILE_MAX_COUNT files.
const versionFileCursorSchema = z
  .string()
  .regex(/^[1-9][0-9]*$/u)
  .transform((text) => Number(text))
  .pipe(z.number().int().lt(ARCHIVE_FILE_MAX_COUNT));

export const formatVersionFileCursor = (fileIndex: number): string =>
{
  return String(fileIndex);
};

const versionFileContentSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('text'), text: z.string() }),
  // The registry answers no file larger than maxBytes; the tarball of the version holds it.
  z.object({ kind: z.literal('too-large'), maxBytes: z.number().int().positive() }),
  z.object({ kind: z.literal('not-utf8') }),
]);

export type VersionFileContent = z.infer<typeof versionFileContentSchema>;

export const packagesRoutes = {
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
    response: packageListSchemas.page,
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
  // At most TRENDING_PACKAGE_MAX_COUNT packages in each list, equal ones by name. Packages of every owner and of every
  // check state appear, the examples too; a reader that shows fewer picks them itself. A new ranking is a new field.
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
    request: z.object({
      name: packageNameSchema,
      version: versionSchema,
      cursor: versionFileCursorSchema.nullable().default(null),
    }),
    response: z.object({ files: z.array(versionFileSchema), nextCursor: z.string().nullable() }),
  },
  // One file of a published version, by its path exactly as listVersionFiles names it.
  getVersionFile: {
    kind: 'json',
    method: 'GET',
    path: '/packages/:name/versions/:version/file',
    accepts: [],
    request: z.object({
      name: packageNameSchema,
      version: versionSchema,
      path: archivePathSchema,
    }),
    response: versionFileSchema.extend({ content: versionFileContentSchema }),
  },
  // The latest run of the check of a version with one compiler, which can differ from what the package document says of
  // it; not-found when the version has no check with that compiler.
  getCheckRun: {
    kind: 'json',
    method: 'GET',
    path: '/packages/:name/versions/:version/checks/:compiler',
    accepts: [],
    request: z.object({ name: packageNameSchema, version: versionSchema, compiler: compilerKeySchema }),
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
