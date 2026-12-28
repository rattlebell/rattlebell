import { describe, expect, it } from 'vitest';

import { formatLimitedList } from './format-limited-list.ts';

describe('formatLimitedList', () =>
{
  it.each([
    { texts: ['a'], text: 'a' },
    { texts: ['a', 'b'], text: 'a or b' },
    { texts: ['a', 'b', 'c', 'd'], text: 'a or b, and 2 more' },
  ])('answers $text for $texts and a limit of 2', ({ texts, text }) =>
  {
    expect(formatLimitedList({ texts: texts, limit: 2, separator: ' or ' })).toBe(text);
  });
});
