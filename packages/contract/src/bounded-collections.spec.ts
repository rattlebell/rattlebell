import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { buildBoundedListSchema, buildBoundedRecordSchema } from './bounded-collections.ts';

const FAULTY_ENTRY_COUNT = 200_000;

const entrySchema = z.object({ name: z.string() });
const entry = { name: 'a' };

const buildRecord = (count: number, value: unknown): Record<string, unknown> =>
{
  return Object.fromEntries(Array.from({ length: count }, (_, index) => [`key${index}`, value]));
};

describe.each([
  {
    collection: 'list',
    schema: buildBoundedListSchema(2, z.array(entrySchema)),
    full: [entry, entry],
    overfull: [entry, entry, entry],
    faulty: [entry, { name: 1 }],
    faultyPath: [1, 'name'],
    long: Array.from({ length: FAULTY_ENTRY_COUNT }, () => null),
    otherValue: {},
  },
  {
    collection: 'record',
    schema: buildBoundedRecordSchema(2, z.record(z.string(), entrySchema)),
    full: buildRecord(2, entry),
    overfull: buildRecord(3, entry),
    faulty: { key0: entry, key1: { name: 1 } },
    faultyPath: ['key1', 'name'],
    long: buildRecord(FAULTY_ENTRY_COUNT, null),
    otherValue: [],
  },
])('the bounded $collection', (testCase) =>
{
  it('takes entries up to its count', () =>
  {
    expect(testCase.schema.parse(testCase.full)).toEqual(testCase.full);
    expect(testCase.schema.safeParse(testCase.overfull).success).toBe(false);
  });

  it('refuses a faulty entry, and names its place', () =>
  {
    const parsed = testCase.schema.safeParse(testCase.faulty);

    expect(parsed.error?.issues.map((issue) => issue.path)).toEqual([testCase.faultyPath]);
  });

  it('refuses a value of another kind', () =>
  {
    expect(testCase.schema.safeParse(testCase.otherValue).success).toBe(false);
  });

  it('names the count alone for a very long one, whose entries no refinement around it sees', () =>
  {
    let isRefined = false;
    const documentSchema = z.object({ entries: testCase.schema }).superRefine(() =>
    {
      isRefined = true;
    });
    const parsed = documentSchema.safeParse({ entries: testCase.long });

    expect(parsed.error?.issues.map((issue) => issue.path)).toEqual([['entries']]);
    expect(isRefined).toBe(false);
  });
});
