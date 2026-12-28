import { describe, expect, it } from 'vitest';

import { buildNearKeys } from './keys.ts';

describe('buildNearKeys', () =>
{
  it('answers one entry for each pair of a holder and a key', () =>
  {
    expect(buildNearKeys(['package', 'crates.demo'], { proved: 'proof', root: 'root' })).toEqual({
      'package.proved': 'proof',
      'package.root': 'root',
      'crates.demo.proved': 'proof',
      'crates.demo.root': 'root',
    });
  });
});
