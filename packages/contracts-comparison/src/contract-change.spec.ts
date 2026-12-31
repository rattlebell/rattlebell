import { describe, expect, it } from 'vitest';

import { buildSpecFunctionChange } from './contract-change.fixtures.ts';
import { contractChangeTiers, getWorstTier, listWeakeningChanges } from './contract-change.ts';

// One of each tier, in the order of a comparison.
const changes = contractChangeTiers.map((tier) => buildSpecFunctionChange({ kind: 'removed' }, { tier: tier }));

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
