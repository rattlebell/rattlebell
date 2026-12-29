import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { ARCHIVE_COMPRESSED_MAX_BYTES, SCOPE_MAX_LENGTH, VERSION_NOTICE_MESSAGE_MAX_LENGTH } from '../limits.ts';
import { packageNameSchema } from '../names.ts';
import { integritySchema, versionSchema } from '../versions.ts';
import { packageVisibilities, publishRoutes } from './publish.ts';

const { deprecateVersions, finalizePublish, startPublish, undeprecateVersions, yankVersion } = publishRoutes;

const releasedUploadIdSchema = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/u);

const releasedStartRequest = {
  name: 'acme__billing',
  version: '1.0.0',
  sizeBytes: 100,
  integrity: `sha256-${'A'.repeat(43)}=`,
};
const releasedFinalizeRequest = { name: 'acme__billing', version: '1.0.0', uploadId: 'upload-of-the-spec' };

// The messages of a publish that gained the visibility, each with what a bell or a registry of version 0.12.0 sends and
// with the schema it reads the message by: a frozen copy, never to follow the schema of today.
describe.each([
  {
    message: 'the request of startPublish',
    schema: startPublish.request,
    released: releasedStartRequest,
    releasedSchema: z.object({
      name: packageNameSchema,
      version: versionSchema,
      sizeBytes: z.number().int().positive().max(ARCHIVE_COMPRESSED_MAX_BYTES),
      integrity: integritySchema,
    }),
  },
  {
    message: 'the answer of startPublish',
    schema: startPublish.response,
    released: {
      uploadId: 'upload-of-the-spec',
      upload: { url: 'https://bucket.test/upload?signature=a', headers: { 'content-length': '100' } },
    },
    releasedSchema: z.object({
      uploadId: releasedUploadIdSchema,
      upload: z.object({ url: z.url(), headers: z.record(z.string(), z.string()) }),
    }),
  },
  {
    message: 'the request of finalizePublish',
    schema: finalizePublish.request,
    released: releasedFinalizeRequest,
    releasedSchema: z.object({ name: packageNameSchema, version: versionSchema, uploadId: releasedUploadIdSchema }),
  },
])('the visibility in $message', (testCase) =>
{
  it('is null where a bell or a registry of version 0.12.0 sends none', () =>
  {
    expect(testCase.schema.parse(testCase.released)).toEqual({ ...testCase.released, visibility: null });
  });

  it.each(packageVisibilities)('is %s, which one of version 0.12.0 reads past', (visibility) =>
  {
    const message = { ...testCase.released, visibility: visibility };

    expect(testCase.schema.parse(message)).toEqual(message);
    expect(testCase.releasedSchema.parse(message)).toEqual(testCase.released);
  });

  it('is no other text', () =>
  {
    expect(testCase.schema.safeParse({ ...testCase.released, visibility: 'internal' }).success).toBe(false);
  });
});

describe.each([
  { route: 'startPublish', request: startPublish.request, released: releasedStartRequest },
  { route: 'finalizePublish', request: finalizePublish.request, released: releasedFinalizeRequest },
])('the request of $route by the scope of its name', (testCase) =>
{
  const flatRequest = { ...testCase.released, name: 'file_path' };

  it('refuses private for a name without one', () =>
  {
    const parsed = testCase.request.safeParse({ ...flatRequest, visibility: 'private' });

    expect(parsed.error?.issues).toMatchObject([
      { path: ['visibility'], message: 'private takes a name with a scope, such as @acme/billing' },
    ]);
  });

  it.each(['public', null])('takes %j for a name without one', (visibility) =>
  {
    expect(testCase.request.safeParse({ ...flatRequest, visibility: visibility }).success).toBe(true);
  });

  it.each(['Acme__billing', `${'a'.repeat(SCOPE_MAX_LENGTH + 1)}__billing`])('refuses %s at the name', (name) =>
  {
    const parsed = testCase.request.safeParse({ ...testCase.released, name: name, visibility: 'private' });

    expect(parsed.error?.issues).toMatchObject([{ path: ['name'], message: 'not a package name' }]);
  });
});

const REFUSED_CHARACTER_TEXT = 'holds a line break, a control character, or a character that shows nothing';

const deprecationRequest = {
  name: 'acme__file_path',
  range: '<2',
  message: 'No longer maintained.',
  successor: 'acme__paths',
};

describe.each([
  {
    route: 'yankVersion',
    request: yankVersion.request,
    fields: { name: 'acme__file_path', version: '1.0.0' },
  },
  { route: 'deprecateVersions', request: deprecateVersions.request, fields: deprecationRequest },
])('the message of $route', (testCase) =>
{
  it.each([
    { kind: 'of the greatest length', message: 'x'.repeat(VERSION_NOTICE_MESSAGE_MAX_LENGTH) },
    // The zero-width non-joiner of a Persian word, and the joiner and the variation selector of an emoji.
    { kind: 'with joiners and an emoji selector', message: 'می\u200Cشود 👨\u200D💻 ⚠\uFE0F' },
  ])('stays as it is $kind', (accepted) =>
  {
    expect(testCase.request.parse({ ...testCase.fields, message: accepted.message }).message).toBe(accepted.message);
  });

  it('loses the white space around it', () =>
  {
    expect(testCase.request.parse({ ...testCase.fields, message: '  Take 1.0.1.\n' }).message).toBe('Take 1.0.1.');
  });

  it.each([
    {
      kind: 'too long',
      message: 'x'.repeat(VERSION_NOTICE_MESSAGE_MAX_LENGTH + 1),
      refusal: 'is longer than 300 characters',
    },
    { kind: 'empty', message: '', refusal: 'holds no visible character' },
    { kind: 'of blanks', message: '   ', refusal: 'holds no visible character' },
    { kind: 'of joiners and selectors', message: '\u200D\uFE0F', refusal: 'holds no visible character' },
    { kind: 'of the Hangul filler', message: '\u3164', refusal: REFUSED_CHARACTER_TEXT },
    { kind: 'of two lines', message: 'Broken.\nInstalled 1 package.', refusal: REFUSED_CHARACTER_TEXT },
    { kind: 'with a line separator', message: 'Broken.\u2028Installed.', refusal: REFUSED_CHARACTER_TEXT },
    { kind: 'with an escape sequence', message: '\u001B[2JBroken.', refusal: REFUSED_CHARACTER_TEXT },
    { kind: 'with a bidirectional override', message: 'Take \u202E1.0.1.', refusal: REFUSED_CHARACTER_TEXT },
    { kind: 'with a zero-width space', message: 'Take\u200B1.0.1.', refusal: REFUSED_CHARACTER_TEXT },
    ...['\u115F', '\u1160', '\u2800', '\u3164', '\uFFA0'].map((filler) =>
    {
      return {
        kind: `with a run of the filler U+${filler.charCodeAt(0).toString(16).toUpperCase()}`,
        message: `Broken.${filler.repeat(80)}Installed.`,
        refusal: REFUSED_CHARACTER_TEXT,
      };
    }),
  ])('is refused $kind', (refused) =>
  {
    const parsed = testCase.request.safeParse({ ...testCase.fields, message: refused.message });

    expect(parsed.error?.issues.map((issue) => ({ path: issue.path, message: issue.message }))).toEqual([
      { path: ['message'], message: refused.refusal },
    ]);
  });
});

describe('deprecateVersions', () =>
{
  it('takes a range or null for every version, and a successor or null for none', () =>
  {
    const wholePackageRequest = { ...deprecationRequest, range: null, successor: null };

    expect(deprecateVersions.request.parse(deprecationRequest)).toEqual(deprecationRequest);
    expect(deprecateVersions.request.parse(wholePackageRequest)).toEqual(wholePackageRequest);
  });

  it('refuses the package as its own successor', () =>
  {
    const parsed = deprecateVersions.request.safeParse({ ...deprecationRequest, successor: deprecationRequest.name });

    expect(parsed.error?.issues).toMatchObject([
      { path: ['successor'], message: 'is the deprecated package itself' },
    ]);
  });
});

describe('undeprecateVersions', () =>
{
  it('reads a query without a range as every version', () =>
  {
    expect(undeprecateVersions.request.parse({ name: 'acme__file_path' })).toEqual({
      name: 'acme__file_path',
      range: null,
    });
  });
});
