import { z } from 'zod';

import { ARCHIVE_COMPRESSED_MAX_BYTES, YANK_MESSAGE_MAX_LENGTH } from '../limits.ts';
import { packageNameSchema } from '../names.ts';
import { yankedVersionSchema } from '../package-document.ts';
import { integritySchema, versionSchema } from '../versions.ts';

import type { RouteGroup } from './entry.ts';

const uploadIdSchema = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/u);
// One line of visible text: a control, format, or separator character could forge lines, escape sequences, or a
// reordered text in the terminal or on the page that shows the message. The joiners of Join_Control are format
// characters that do neither, and Persian, Indic scripts, and emoji need them. Trim keeps them and the other default
// ignorable characters, such as the Hangul filler, which show nothing around blanks alone.
const yankMessageSchema = z.string().trim().min(1).max(YANK_MESSAGE_MAX_LENGTH).regex(
  /^(?:[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]|\p{Join_Control})*$/u,
  'holds a line break, a control character, or a formatting character',
).regex(/[^\s\p{Default_Ignorable_Code_Point}]/u, 'holds no visible character');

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
    request: z.object({ name: packageNameSchema, version: versionSchema, message: yankMessageSchema }),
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
} satisfies RouteGroup;
