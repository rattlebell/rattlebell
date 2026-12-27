import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { ACCOUNT_BATCH_MAX_COUNT } from '../limits.ts';
import { scopeSchema } from '../names.ts';
import { buildAccountBatchResultsSchema, buildAccountBatchSchema } from './account-batch.ts';

const buildScopeTexts = (count: number): string[] =>
{
  return Array.from({ length: count }, (_value, index) => `scope${index}`);
};

describe('buildAccountBatchSchema', () =>
{
  const batchSchema = buildAccountBatchSchema(scopeSchema);

  it.each([1, ACCOUNT_BATCH_MAX_COUNT])('takes %i items', (count) =>
  {
    expect(batchSchema.parse(buildScopeTexts(count))).toEqual(buildScopeTexts(count));
  });

  it.each([
    { case: 'no item', items: [] },
    { case: 'more items than one submit holds', items: buildScopeTexts(ACCOUNT_BATCH_MAX_COUNT + 1) },
    { case: 'an item twice', items: ['acme', 'acme'] },
    { case: 'an item its schema refuses', items: ['acme', 'Acme'] },
  ])('refuses $case', (testCase) =>
  {
    expect(batchSchema.safeParse(testCase.items).success).toBe(false);
  });
});

describe('buildAccountBatchResultsSchema', () =>
{
  const resultsSchema = buildAccountBatchResultsSchema({
    itemShape: { scope: scopeSchema },
    addedShape: { ownerCount: z.number() },
  });
  const error = { code: 'name-taken', message: 'The scope is taken.', fix: 'Ask its owner.' };

  it('reads an item that was added beside one that was refused', () =>
  {
    const results = [
      { outcome: 'added', scope: 'acme', ownerCount: 2 },
      { outcome: 'refused', scope: 'octo', error: error },
    ];

    expect(resultsSchema.parse(results)).toEqual(results);
  });

  it('refuses a refusal without its error, and an add without what it brought', () =>
  {
    expect(resultsSchema.safeParse([{ outcome: 'refused', scope: 'octo' }]).success).toBe(false);
    expect(resultsSchema.safeParse([{ outcome: 'added', scope: 'acme' }]).success).toBe(false);
  });
});
