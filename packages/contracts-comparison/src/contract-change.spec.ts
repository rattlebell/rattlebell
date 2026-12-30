import type { ContractChange } from './contract-change.ts';

import { describe, expect, it } from 'vitest';

import { contractChangeTiers, listWeakeningChanges } from './contract-change.ts';

describe('listWeakeningChanges', () =>
{
  it('keeps what may take something from a caller, an unknown change too, in its order', () =>
  {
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

    expect(listWeakeningChanges({ changes: changes }).map((change) => change.tier)).toEqual([
      'breaking',
      'weaker',
      'unknown',
    ]);
  });
});
