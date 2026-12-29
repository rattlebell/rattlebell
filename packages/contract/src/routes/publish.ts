import { z } from 'zod';

import type { PackageName } from '../names.ts';

import { ARCHIVE_COMPRESSED_MAX_BYTES } from '../limits.ts';
import { getPackageScope, packageNameSchema } from '../names.ts';
import { versionDeprecationSchema, yankedVersionSchema } from '../package-document.ts';
import { integritySchema, rangeSchema, versionSchema } from '../versions.ts';
import { versionNoticeMessageSchema } from './notice-text.ts';

import type { RouteGroup } from './entry.ts';

const uploadIdSchema = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/u);

// The published versions a deprecation reaches: with null every one, prereleases included, and with a range each that
// isVersionSatisfying of versions.ts admits. Every other version stays as it is, one published later included.
const deprecatedRangeSchema = rangeSchema.nullable();

// The versions the call reached. Empty when the range holds no published version, so nothing changed.
const reachedVersionsSchema = z.array(versionSchema);

export const packageVisibilities = ['public', 'private'] as const;

export const packageVisibilitySchema = z.enum(packageVisibilities);

export type PackageVisibility = z.infer<typeof packageVisibilitySchema>;

// null where a bell or a registry that knows public packages alone sends none.
const publishVisibilitySchema = packageVisibilitySchema.nullable().default(null);

const isVisibilityOfName = (request: { name: PackageName; visibility: PackageVisibility | null; }): boolean =>
{
  return request.visibility !== 'private' || getPackageScope(request.name) !== null;
};

const unscopedPrivateRefusal = {
  path: ['visibility'],
  message: 'private takes a name with a scope, such as @acme/billing',
  // zod refines an object whose fields it refused too, and a refused name is no PackageName.
  when: (payload: z.core.ParsePayload): boolean =>
  {
    return payload.issues.length === 0;
  },
};

export const publishRoutes = {
  // Checks name, owner, version, and size, and answers with where to PUT the tarball: exactly these bytes, or the
  // bucket refuses them. It also fixes the visibility of the version.
  startPublish: {
    kind: 'json',
    method: 'POST',
    path: '/packages/:name/versions/:version/upload',
    accepts: ['cli', 'ci', 'oidc'],
    request: z.object({
      name: packageNameSchema,
      version: versionSchema,
      sizeBytes: z.number().int().positive().max(ARCHIVE_COMPRESSED_MAX_BYTES),
      integrity: integritySchema,
      // null takes the one the package has, and public for a new name. invalid-request refuses another one than the
      // package has, but only to a caller who may publish it: everybody else is refused for the missing right, so the
      // answer does not tell them the visibility.
      visibility: publishVisibilitySchema,
    }).refine(isVisibilityOfName, unscopedPrivateRefusal),
    response: z.object({
      uploadId: uploadIdSchema,
      upload: z.object({ url: z.url(), headers: z.record(z.string(), z.string()) }),
      // The visibility the version gets, never an echo of the request. null says that the registry would publish it for
      // everyone, so whoever means private uploads nothing.
      visibility: publishVisibilitySchema,
    }),
  },
  // Inspects the uploaded tarball and, when it holds, publishes the version with the visibility startPublish fixed for the
  // upload: null stands for that one too, never for public. invalid-request refuses another one, and an upload whose
  // package got the other visibility since its start.
  finalizePublish: {
    kind: 'json',
    method: 'POST',
    path: '/packages/:name/versions/:version/finalize',
    accepts: ['cli', 'ci', 'oidc'],
    request: z.object({
      name: packageNameSchema,
      version: versionSchema,
      uploadId: uploadIdSchema,
      visibility: publishVisibilitySchema,
    }).refine(isVisibilityOfName, unscopedPrivateRefusal),
    response: z.object({
      name: packageNameSchema,
      version: versionSchema,
      integrity: integritySchema,
      publishedAt: z.iso.datetime(),
    }),
  },
  unpublishVersion: {
    kind: 'json',
    method: 'DELETE',
    path: '/packages/:name/versions/:version',
    accepts: ['session', 'cli'],
    request: z.object({ name: packageNameSchema, version: versionSchema }),
    response: z.object({ name: packageNameSchema, version: versionSchema, state: z.literal('unpublished') }),
  },
  // Marks a published version so a new resolution does not take it, with no window and whatever depends on it; a
  // yank of a yanked version replaces its message and its time.
  yankVersion: {
    kind: 'json',
    method: 'POST',
    path: '/packages/:name/versions/:version/yank',
    accepts: ['session', 'cli'],
    request: z.object({ name: packageNameSchema, version: versionSchema, message: versionNoticeMessageSchema }),
    response: yankedVersionSchema,
  },
  unyankVersion: {
    kind: 'json',
    method: 'DELETE',
    path: '/packages/:name/versions/:version/yank',
    accepts: ['session', 'cli'],
    request: z.object({ name: packageNameSchema, version: versionSchema }),
    response: z.object({ name: packageNameSchema, version: versionSchema, yank: z.null() }),
  },
  // Sets one deprecation on each version it reaches, in place of the one a version has already. Whoever may yank a
  // version of the package may call it. not-found says that the registry holds no package of the name.
  deprecateVersions: {
    kind: 'json',
    method: 'POST',
    path: '/packages/:name/deprecation',
    accepts: ['session', 'cli'],
    request: z.object({
      name: packageNameSchema,
      range: deprecatedRangeSchema,
      message: versionNoticeMessageSchema,
      successor: packageNameSchema.nullable(),
    }).refine((request) => request.successor !== request.name, {
      path: ['successor'],
      message: 'is the deprecated package itself',
    }),
    response: z.object({
      name: packageNameSchema,
      versions: reachedVersionsSchema,
      deprecation: versionDeprecationSchema,
    }),
  },
  // Takes the deprecation from each version it reaches, also from one that has none.
  undeprecateVersions: {
    kind: 'json',
    method: 'DELETE',
    path: '/packages/:name/deprecation',
    accepts: ['session', 'cli'],
    request: z.object({ name: packageNameSchema, range: deprecatedRangeSchema.default(null) }),
    response: z.object({ name: packageNameSchema, versions: reachedVersionsSchema, deprecation: z.null() }),
  },
} satisfies RouteGroup;
