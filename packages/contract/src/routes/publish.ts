import { z } from 'zod';

import { ARCHIVE_COMPRESSED_MAX_BYTES, VERSION_NOTICE_MESSAGE_MAX_LENGTH } from '../limits.ts';
import { packageNameSchema } from '../names.ts';
import { versionDeprecationSchema, versionNoticeRefusedCharacters, yankedVersionSchema } from '../package-document.ts';
import { integritySchema, rangeSchema, versionSchema } from '../versions.ts';

import type { RouteGroup } from './entry.ts';

const uploadIdSchema = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/u);

// The message of a yank or a deprecation, one line of visible text. Each refusal ends a sentence that starts with what
// was refused, such as `The option --message`. Trim keeps the joiners and the other default ignorable characters, such as
// the Hangul filler, and the blank braille pattern U+2800 is a symbol by its category: none of them shows anything.
const versionNoticeMessageSchema = z.string()
  .trim()
  .max(VERSION_NOTICE_MESSAGE_MAX_LENGTH, `is longer than ${VERSION_NOTICE_MESSAGE_MAX_LENGTH} characters`)
  .refine(
    (message) => message.search(versionNoticeRefusedCharacters) === -1,
    'holds a line break, a control character, or a formatting character',
  )
  .regex(/[^\s\p{Default_Ignorable_Code_Point}\u2800]/u, 'holds no visible character');

// The published versions a deprecation reaches: with null every one, prereleases included, and with a range each that
// isVersionSatisfying of versions.ts admits. Every other version stays as it is, one published later included.
const deprecatedRangeSchema = rangeSchema.nullable();

// The versions the call reached. Empty when the range holds no published version, so nothing changed.
const reachedVersionsSchema = z.array(versionSchema);

export const publishRoutes = {
  // Checks name, owner, version, and size, and answers with where to PUT the tarball: exactly these bytes, or the
  // bucket refuses them.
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
    }),
    response: z.object({
      uploadId: uploadIdSchema,
      upload: z.object({ url: z.url(), headers: z.record(z.string(), z.string()) }),
    }),
  },
  // Inspects the uploaded tarball and, when it holds, publishes the version.
  finalizePublish: {
    kind: 'json',
    method: 'POST',
    path: '/packages/:name/versions/:version/finalize',
    accepts: ['cli', 'ci', 'oidc'],
    request: z.object({ name: packageNameSchema, version: versionSchema, uploadId: uploadIdSchema }),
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
