import type { SourcePlace } from '@rattlebell/contract/checks';

import { describe, expect, it } from 'vitest';

import { sortBySource } from './source-order.ts';

type SpecEntry = {
  declaration: { path: string; place: SourcePlace; };
};

const buildEntry = (path: string, place: SourcePlace): SpecEntry =>
{
  return { declaration: { path: path, place: place } };
};

describe('sortBySource', () =>
{
  it('keeps the files in the order of their first entry, and orders each by line, column, and path', () =>
  {
    const entries = [
      buildEntry('later', { path: 'src/shapes.rt', line: 9, column: 1 }),
      buildEntry('first', { path: 'src/lib.rt', line: 1, column: 1 }),
      buildEntry('by_macro_b', { path: 'src/shapes.rt', line: 5, column: 3 }),
      buildEntry('by_macro_a', { path: 'src/shapes.rt', line: 5, column: 3 }),
      buildEntry('before_macro', { path: 'src/shapes.rt', line: 5, column: 1 }),
    ];

    const sorted = sortBySource(entries, (entry) => entry.declaration);

    expect(sorted.map((entry) => entry.declaration.path)).toEqual([
      'before_macro',
      'by_macro_a',
      'by_macro_b',
      'later',
      'first',
    ]);
  });
});
