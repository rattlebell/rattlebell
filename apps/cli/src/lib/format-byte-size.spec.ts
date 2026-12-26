import { describe, expect, it } from 'vitest';

import { formatByteSize } from './format-byte-size.ts';

describe('formatByteSize', () =>
{
  it.each([
    [0, '0 bytes'],
    [1, '1 byte'],
    [999, '999 bytes'],
    [1000, '1.0 kB'],
    [9949, '9.9 kB'],
    [9950, '10 kB'],
    [999_499, '999 kB'],
    [999_500, '1.0 MB'],
    [34_200_000, '34 MB'],
    [3_210_000_000, '3.2 GB'],
  ])('writes %i as %s', (sizeBytes, text) =>
  {
    expect(formatByteSize(sizeBytes)).toBe(text);
  });
});
