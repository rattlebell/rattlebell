import { describe, expect, it } from 'vitest';

import { formatTextList } from './format-text-list.ts';

describe('formatTextList', () =>
{
  it.each([
    [['a'], 'a'],
    [['a', 'b'], 'a and b'],
    [['a', 'b', 'c'], 'a, b, and c'],
  ])('writes %j as "%s"', (texts, text) =>
  {
    expect(formatTextList(texts)).toBe(text);
  });
});
