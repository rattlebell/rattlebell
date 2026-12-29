import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { buildSpecAdvisory } from './advisories.fixtures.ts';
import {
  advisoryIdSchema,
  advisorySchema,
  affectedRangeSchema,
  compareSeverities,
  findAffectedRange,
  listAffectedVersions,
} from './advisories.ts';
import { versionSchema } from './versions.ts';

describe('advisoryIdSchema', () =>
{
  it.each(['RATTLEBELL-2026-0001', 'RATTLEBELL-7f3k-q2xv'])('takes %s', (id) =>
  {
    expect(advisoryIdSchema.parse(id)).toBe(id);
  });

  it.each(['', 'RATTLEBELL-', 'CVE-2026-12345', 'rattlebell-2026-0001', 'RATTLEBELL-2026/0001', 'RATTLEBELL-1\n'])(
    'refuses %j',
    (id) =>
    {
      expect(advisoryIdSchema.safeParse(id).success).toBe(false);
    },
  );
});

describe('advisorySchema', () =>
{
  // One refused text would hide the whole advisory from its readers.
  it('reads texts no route takes', () =>
  {
    const texts = {
      summary: `\u202E${'long '.repeat(1000)}`,
      details: '\u001B[2J',
      aliases: ['an alias'],
      references: [{ url: 'http://example.com/a b' }],
    };

    expect(buildSpecAdvisory(texts)).toMatchObject(texts);
  });

  it('refuses a severity it does not know', () =>
  {
    const parsed = advisorySchema.safeParse({ ...buildSpecAdvisory(), severity: 'none' });

    expect(parsed.error?.issues).toMatchObject([
      { path: ['severity'], message: 'is not low, medium, high, or critical' },
    ]);
  });
});

describe('compareSeverities', () =>
{
  it('sorts the least severe first', () =>
  {
    expect((['high', 'low', 'critical', 'medium'] as const).toSorted(compareSeverities)).toEqual([
      'low',
      'medium',
      'high',
      'critical',
    ]);
  });
});

describe('findAffectedRange', () =>
{
  const affected = z.array(affectedRangeSchema).parse([
    { introduced: null, fixed: '1.4.2' },
    { introduced: '2.0.0', fixed: '2.1.0' },
    { introduced: '3.0.0', fixed: null },
  ]);
  const [first, second, third] = affected;

  it.each([
    { version: '0.0.1-alpha', reached: 'from the first version on', range: first },
    { version: '1.4.1', reached: 'right before the fix', range: first },
    { version: '1.4.2-rc.1', reached: 'as a prerelease of the fix', range: first },
    { version: '1.4.2', reached: 'by no range at the fix itself', range: null },
    { version: '2.0.0-rc.1', reached: 'by no range as a prerelease of the first affected one', range: null },
    { version: '2.0.0', reached: 'at the first affected version', range: second },
    { version: '2.1.0', reached: 'by no range at the second fix', range: null },
    { version: '10.0.0', reached: 'long after the first affected version without a fix', range: third },
  ])('reaches $version $reached', (testCase) =>
  {
    expect(findAffectedRange(affected, versionSchema.parse(testCase.version))).toEqual(testCase.range);
  });
});

describe('listAffectedVersions', () =>
{
  it('keeps the versions the ranges reach, in their order', () =>
  {
    const { affected } = buildSpecAdvisory();
    const versions = z.array(versionSchema).parse(['2.1.0', '2.0.5', '1.4.2', '1.0.0', '0.9.0']);

    expect(listAffectedVersions(affected, versions)).toEqual(['2.0.5', '1.0.0']);
    expect(listAffectedVersions([], versions)).toEqual([]);
  });
});
