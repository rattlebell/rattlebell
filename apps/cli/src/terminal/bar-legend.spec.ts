import { describe, expect, it } from 'vitest';

import { formatBarLegend, sumBarCounts } from './bar-legend.ts';

const buildParts = (first: number, second: number): Parameters<typeof formatBarLegend>[0] =>
{
  return [{ role: 'done', label: 'proved', count: first }, { role: 'aside', label: 'open', count: second }];
};

describe('formatBarLegend', () =>
{
  it('gives each column one width, with the numbers at its right edge', () =>
  {
    expect(formatBarLegend(buildParts(5, 1995))).toEqual([
      ['proved', '    5', ' <1 %'],
      ['open  ', '1,995', '>99 %'],
    ]);
  });

  it('writes no share as none or as all where it is not', () =>
  {
    expect(formatBarLegend(buildParts(0, 0)).map((cells) => cells[2])).toEqual(['0 %', '0 %']);
    expect(formatBarLegend(buildParts(0, 7)).map((cells) => cells[2])).toEqual(['  0 %', '100 %']);
  });
});

describe('sumBarCounts', () =>
{
  it('adds the counts of the parts', () =>
  {
    expect(sumBarCounts(buildParts(2, 3))).toBe(5);
  });
});
