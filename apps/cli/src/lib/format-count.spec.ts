import { describe, expect, it } from 'vitest';

import { formatCount } from './format-count.ts';

describe('formatCount', () =>
{
  it.each([
    [0, '0 packages'],
    [1, '1 package'],
    [2, '2 packages'],
  ])('writes the count %i as %s', (count, text) =>
  {
    expect(formatCount(count, 'package', 'packages')).toBe(text);
  });
});
