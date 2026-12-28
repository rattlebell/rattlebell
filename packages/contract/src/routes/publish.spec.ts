import { describe, expect, it } from 'vitest';

import { VERSION_NOTICE_MESSAGE_MAX_LENGTH } from '../limits.ts';
import { publishRoutes } from './publish.ts';

const { deprecateVersions, undeprecateVersions, yankVersion } = publishRoutes;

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
