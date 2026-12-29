import { describe, expect, it } from 'vitest';

import { buildSpecAdvisory } from '../advisories.fixtures.ts';
import {
  ADVISORY_AFFECTED_RANGE_MAX_COUNT,
  ADVISORY_ALIAS_MAX_COUNT,
  ADVISORY_ALIAS_MAX_LENGTH,
  ADVISORY_DETAILS_MAX_LENGTH,
  ADVISORY_REFERENCE_MAX_COUNT,
  ADVISORY_REFERENCE_URL_MAX_LENGTH,
} from '../limits.ts';
import { advisoriesRoutes } from './advisories.ts';

const { changeAdvisory, fileAdvisory, listPackageAdvisories } = advisoriesRoutes;

const { id, name, summary, details, affected, severity, aliases, references } = buildSpecAdvisory();
const filing = {
  name: name,
  summary: summary,
  details: details,
  affected: affected,
  severity: severity,
  aliases: aliases,
  references: references,
};

const buildRanges = (count: number): object[] =>
{
  return Array.from({ length: count }, (_, index) => ({ introduced: `${index}.0.0`, fixed: `${index}.1.0` }));
};

const buildUrlOfLength = (length: number): string =>
{
  return 'https://example.com/'.padEnd(length, 'a');
};

const SUMMARY_CHARACTER_REFUSAL = 'holds a line break, a control character, or a character that shows nothing';
const DETAILS_CHARACTER_REFUSAL = 'holds a control character or a character that shows nothing';
const VERSION_REFUSAL = 'not a semantic version';
const RANGE_ORDER_REFUSAL = 'holds ranges that overlap, touch, or stand in no ascending order';
const EMPTY_RANGE_REFUSAL = 'holds a range that ends at or before its first version';
const ALIAS_CHARACTER_REFUSAL = 'holds an id with a character that is no letter, no digit, and none of : _ . -';

const acceptedFields: { kind: string; fields: object; }[] = [
  { kind: 'details of several lines with tabs and joiners', fields: { details: 'First.\n\n\tSecond 👨\u200D💻.' } },
  { kind: 'details of the greatest length', fields: { details: 'x'.repeat(ADVISORY_DETAILS_MAX_LENGTH) } },
  { kind: 'no details, no aliases, and no references', fields: { details: null, aliases: [], references: [] } },
  { kind: 'a range of every version', fields: { affected: [{ introduced: null, fixed: null }] } },
  { kind: 'the most ranges', fields: { affected: buildRanges(ADVISORY_AFFECTED_RANGE_MAX_COUNT) } },
  { kind: 'the longest alias', fields: { aliases: ['A'.repeat(ADVISORY_ALIAS_MAX_LENGTH)] } },
  { kind: 'aliases of other databases', fields: { aliases: ['GHSA-7rjr-3q55-vv33', 'x_a:b_c.d'] } },
  {
    kind: 'references with a query and a fragment, and the longest one',
    fields: {
      references: [
        { url: 'https://example.com/a?b=%20c&d=[e]#f' },
        { url: buildUrlOfLength(ADVISORY_REFERENCE_URL_MAX_LENGTH) },
      ],
    },
  },
];

// Each field with the one refusal it brings.
const refusedFields: { kind: string; fields: object; refusal: string; }[] = [
  { kind: 'a summary of two lines', fields: { summary: 'A\nB' }, refusal: SUMMARY_CHARACTER_REFUSAL },
  {
    kind: 'too long details',
    fields: { details: 'x'.repeat(ADVISORY_DETAILS_MAX_LENGTH + 1) },
    refusal: 'is longer than 10000 characters',
  },
  { kind: 'details of blanks', fields: { details: ' \n ' }, refusal: 'holds no visible character' },
  { kind: 'details with an escape sequence', fields: { details: 'A\u001B[2J' }, refusal: DETAILS_CHARACTER_REFUSAL },
  { kind: 'details with a lone carriage return', fields: { details: 'A\rB' }, refusal: DETAILS_CHARACTER_REFUSAL },
  { kind: 'details with a line separator', fields: { details: 'A\u2028B' }, refusal: DETAILS_CHARACTER_REFUSAL },
  { kind: 'details with a reordered text', fields: { details: 'A\u202EB' }, refusal: DETAILS_CHARACTER_REFUSAL },
  { kind: 'no range', fields: { affected: [] }, refusal: 'holds no range' },
  {
    kind: 'too many ranges',
    fields: { affected: buildRanges(ADVISORY_AFFECTED_RANGE_MAX_COUNT + 1) },
    refusal: 'holds more than 20 ranges',
  },
  {
    kind: 'a range from a text that is no version',
    fields: { affected: [{ introduced: 'abc', fixed: '1.0.0' }] },
    refusal: VERSION_REFUSAL,
  },
  {
    kind: 'a range up to a text that is no version',
    fields: { affected: [{ introduced: '1.0.0', fixed: 'abc' }] },
    refusal: VERSION_REFUSAL,
  },
  {
    kind: 'a second range from a text that is no version',
    fields: { affected: [{ introduced: '1.0.0', fixed: '1.1.0' }, { introduced: 'abc', fixed: null }] },
    refusal: VERSION_REFUSAL,
  },
  {
    kind: 'a range that ends at its first version',
    fields: { affected: [{ introduced: '1.0.0', fixed: '1.0.0' }] },
    refusal: EMPTY_RANGE_REFUSAL,
  },
  {
    kind: 'a range that ends before its first version',
    fields: { affected: [{ introduced: '2.0.0', fixed: '1.0.0' }] },
    refusal: EMPTY_RANGE_REFUSAL,
  },
  {
    kind: 'ranges that overlap',
    fields: { affected: [{ introduced: '1.0.0', fixed: '1.5.0' }, { introduced: '1.4.0', fixed: '1.6.0' }] },
    refusal: RANGE_ORDER_REFUSAL,
  },
  {
    kind: 'ranges that touch',
    fields: { affected: [{ introduced: '1.0.0', fixed: '1.5.0' }, { introduced: '1.5.0', fixed: '1.6.0' }] },
    refusal: RANGE_ORDER_REFUSAL,
  },
  {
    kind: 'ranges in descending order',
    fields: { affected: [{ introduced: '2.0.0', fixed: '2.1.0' }, { introduced: '1.0.0', fixed: '1.1.0' }] },
    refusal: RANGE_ORDER_REFUSAL,
  },
  {
    kind: 'a range behind one without a fix',
    fields: { affected: [{ introduced: '1.0.0', fixed: null }, { introduced: '2.0.0', fixed: null }] },
    refusal: RANGE_ORDER_REFUSAL,
  },
  {
    kind: 'a second range from the first version on',
    fields: { affected: [{ introduced: '1.0.0', fixed: '1.1.0' }, { introduced: null, fixed: '2.0.0' }] },
    refusal: RANGE_ORDER_REFUSAL,
  },
  { kind: 'an unknown severity', fields: { severity: 'none' }, refusal: 'is not low, medium, high, or critical' },
  { kind: 'an alias with a blank', fields: { aliases: ['CVE 1'] }, refusal: ALIAS_CHARACTER_REFUSAL },
  { kind: 'an empty alias', fields: { aliases: [''] }, refusal: ALIAS_CHARACTER_REFUSAL },
  {
    kind: 'a too long alias',
    fields: { aliases: ['A'.repeat(ADVISORY_ALIAS_MAX_LENGTH + 1)] },
    refusal: 'holds an id longer than 64 characters',
  },
  {
    kind: 'too many aliases',
    fields: { aliases: Array.from({ length: ADVISORY_ALIAS_MAX_COUNT + 1 }, (_, index) => `CVE-2026-${index}`) },
    refusal: 'holds more than 20 ids',
  },
  {
    kind: 'too many references',
    fields: { references: Array.from({ length: ADVISORY_REFERENCE_MAX_COUNT + 1 }, () => ({ url: 'https://a.test' })) },
    refusal: 'holds more than 20 URLs',
  },
  {
    kind: 'a too long reference',
    fields: { references: [{ url: buildUrlOfLength(ADVISORY_REFERENCE_URL_MAX_LENGTH + 1) }] },
    refusal: 'holds a URL longer than 2048 characters',
  },
  ...[
    '',
    'http://example.com',
    'javascript:alert(1)',
    'https:example.com',
    'https://',
    'https:///example.com',
    'https://example.com/a b',
    'https://example.com/a\nb',
    'https://example.com\\@evil.test',
    // A Cyrillic letter in place of the first e.
    'https://\u0435xample.com',
    'https://example.com:99999',
  ].map((url) =>
  {
    return {
      kind: `the reference ${JSON.stringify(url)}`,
      fields: { references: [{ url: url }] },
      refusal: 'holds a text that is no https URL',
    };
  }),
  ...['https://example.com@evil.test', 'https://a:b@evil.test', 'https://:b@evil.test'].map((url) =>
  {
    return {
      kind: `the reference ${url}`,
      fields: { references: [{ url: url }] },
      refusal: 'holds a URL with a user name or a password',
    };
  }),
];

describe.each([
  { route: 'fileAdvisory', request: fileAdvisory.request, ownFields: filing },
  { route: 'changeAdvisory', request: changeAdvisory.request, ownFields: { id: id } },
])('the fields of $route', (testCase) =>
{
  it.each(acceptedFields)('take $kind', (accepted) =>
  {
    const request = { ...testCase.ownFields, ...accepted.fields };

    expect(testCase.request.parse(request)).toEqual(request);
  });

  it('take the line breaks of Windows as line feeds, without the white space around the text', () =>
  {
    const request = { ...testCase.ownFields, details: '\r\nFirst.\r\nSecond.\r\n' };

    expect(testCase.request.parse(request).details).toBe('First.\nSecond.');
  });

  it.each(refusedFields)('refuse $kind', (refused) =>
  {
    const parsed = testCase.request.safeParse({ ...testCase.ownFields, ...refused.fields });

    expect(parsed.error?.issues.map((issue) => ({ field: issue.path[0], message: issue.message }))).toEqual([
      { field: Object.keys(refused.fields)[0], message: refused.refusal },
    ]);
  });
});

describe('fileAdvisory', () =>
{
  it.each(Object.keys(filing))('needs the field %s', (field) =>
  {
    expect(fileAdvisory.request.safeParse({ ...filing, [field]: undefined }).success).toBe(false);
  });
});

describe('changeAdvisory', () =>
{
  it('leaves out what the request leaves out, so a change clears nothing by itself', () =>
  {
    expect(changeAdvisory.request.parse({ id: id, severity: 'low' })).toEqual({ id: id, severity: 'low' });
  });

  it.each([{ id: id }, { id: id, severity: undefined }])('refuses %j, which names no field', (request) =>
  {
    const parsed = changeAdvisory.request.safeParse(request);

    expect(parsed.error?.issues).toMatchObject([{ path: [], message: 'names no field to change' }]);
  });
});

describe('listPackageAdvisories', () =>
{
  it('starts at the first page and answers withdrawn advisories too', () =>
  {
    const page = {
      advisories: [buildSpecAdvisory(), buildSpecAdvisory({ withdrawnAt: '2026-12-02T10:00:00.000Z' })],
      nextCursor: null,
    };

    expect(listPackageAdvisories.request.parse({ name: name })).toEqual({ name: name, cursor: null });
    expect(listPackageAdvisories.response.parse(page)).toEqual(page);
  });
});
