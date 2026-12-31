import type { ContractChange } from './contract-change.ts';

import { describe, expect, it } from 'vitest';

import { contractChangeTiers, getWorstTier, listWeakeningChanges } from './contract-change.ts';

// One of each tier, in the order of a comparison.
const changes = contractChangeTiers.map((tier): ContractChange =>
{
  return {
    subject: 'function',
    path: `geometry::${tier}`,
    tier: tier,
    beforePlace: { path: 'src/lib.rt', line: 1, column: 1 },
    afterPlace: null,
    detail: { kind: 'removed' },
    canStemFromCompilers: false,
  };
});

describe('getWorstTier', () =>
{
  it('names the tier that asks for the most care, and none without a change', () =>
  {
    expect(getWorstTier({ changes: changes })).toBe('breaking');
    expect(getWorstTier({ changes: changes.slice(3) })).toBe('note');
    expect(getWorstTier({ changes: [] })).toBeNull();
  });
});

describe('listWeakeningChanges', () =>
{
  it('keeps what may take something from a caller, an unknown change too, in its order', () =>
  {
    expect(listWeakeningChanges({ changes: changes }).map((change) => change.tier)).toEqual([
      'breaking',
      'weaker',
      'unknown',
    ]);
  });
});
