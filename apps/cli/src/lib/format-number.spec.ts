import { describe, expect, it } from 'vitest';

import { formatNumber } from './format-number.ts';

describe('formatNumber', () =>
{
  it.each([
    [0, '0'],
    [999, '999'],
    [1000, '1,000'],
    [1234567, '1,234,567'],
  ])('writes %i as %s', (value, text) =>
  {
    expect(formatNumber(value)).toBe(text);
  });
});
