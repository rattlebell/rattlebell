import { describe, expect, it } from 'vitest';

import { listContractParts } from './contract-parts.ts';
import { buildSpecEntry } from './page.fixtures.ts';

describe('listContractParts', () =>
{
  it('puts the bounds before the clauses, and a note below the neighbors that share it', () =>
  {
    const entry = buildSpecEntry({
      bounds: ['T: core::cmp::Ord'],
      clauses: [
        { text: 'requires { a }', note: null },
        { text: 'requires* { b }', note: 'On raw memory.' },
        { text: 'ensures* { c }', note: 'On raw memory.' },
        { text: 'ensures { d }', note: null },
      ],
    });

    expect(listContractParts(entry)).toEqual([
      { text: 'where T: core::cmp::Ord\nrequires { a }', note: null },
      { text: 'requires* { b }\nensures* { c }', note: 'On raw memory.' },
      { text: 'ensures { d }', note: null },
    ]);
  });

  it('answers nothing for an entry without a bound and a clause', () =>
  {
    expect(listContractParts(buildSpecEntry())).toEqual([]);
  });
});
