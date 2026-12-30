import { describe, expect, it } from 'vitest';

import { pairEntries } from './pair-entries.ts';

const pairWords = (before: string[], after: string[]): ReturnType<typeof pairEntries<string>> =>
{
  // The whole word, then its first letter.
  return pairEntries({ before: before, after: after, pairKeys: [(word) => word, (word) => word.slice(0, 1)] });
};

describe('pairEntries', () =>
{
  it('pairs by the first key before it tries the next', () =>
  {
    expect(pairWords(['ab', 'ac'], ['ac', 'ad'])).toEqual({
      current: [{ before: 'ac', after: 'ac' }, { before: 'ab', after: 'ad' }],
      gone: [],
    });
  });

  it('gives what came in the order of the later list, and what is gone in that of the earlier one', () =>
  {
    expect(pairWords(['z', 'a', 'y'], ['c', 'a', 'b'])).toEqual({
      current: [{ before: null, after: 'c' }, { before: 'a', after: 'a' }, { before: null, after: 'b' }],
      gone: ['z', 'y'],
    });
  });

  it.each([
    { before: ['a', 'a', 'a'], after: ['a'], currentCount: 1, goneCount: 2 },
    { before: ['a'], after: ['a', 'a', 'a'], currentCount: 3, goneCount: 0 },
  ])('takes each of the equal entries $before and $after once', ({ before, after, currentCount, goneCount }) =>
  {
    const { current, gone } = pairWords(before, after);

    expect(current).toHaveLength(currentCount);
    expect(current.filter((pair) => pair.before !== null)).toHaveLength(1);
    expect(gone).toHaveLength(goneCount);
  });

  it('pairs 100,000 entries under one key without searching for any', () =>
  {
    const words = Array.from({ length: 100_000 }, (_, i) => `a${i}`);

    expect(pairWords(words, words.toReversed().map((word) => `${word}x`)).gone).toEqual([]);
  });
});
