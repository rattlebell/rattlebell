import { describe, expect, it } from 'vitest';

import { joinNeighbors } from './join-neighbors.ts';

const joinCloseNumbers = (last: number[], next: number[]): number[] | null =>
{
  const [lastStart = 0] = last;
  const [nextStart = 0] = next;

  return nextStart - lastStart < 10 ? [...last, ...next] : null;
};

describe('joinNeighbors', () =>
{
  it('folds each item into the one kept before it, and keeps the two apart for null', () =>
  {
    expect(joinNeighbors([[0], [6], [12], [18], [40]], joinCloseNumbers)).toEqual([[0, 6], [12, 18], [40]]);
  });

  it('joins no items that stand apart', () =>
  {
    const joinEqual = (last: string, next: string): string | null => last === next ? last : null;

    expect(joinNeighbors(['a', 'a', 'b', 'a'], joinEqual)).toEqual(['a', 'b', 'a']);
  });

  it('answers no items with none and leaves the given ones as they are', () =>
  {
    const items = [[0], [1]];

    expect(joinNeighbors([], joinCloseNumbers)).toEqual([]);
    expect(joinNeighbors(items, joinCloseNumbers)).toEqual([[0, 1]]);
    expect(items).toEqual([[0], [1]]);
  });
});
