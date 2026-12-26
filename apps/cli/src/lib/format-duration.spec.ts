import { describe, expect, it } from 'vitest';

import { formatDuration, formatElapsedTime } from './format-duration.ts';

describe('formatDuration', () =>
{
  it.each([
    [0, '0.0 s'],
    [58_900, '58.9 s'],
    [59_940, '59.9 s'],
    [59_960, '1 min 0 s'],
    [60_000, '1 min 0 s'],
    [125_400, '2 min 5 s'],
    [3_600_000, '60 min 0 s'],
  ])('writes %i ms as %s', (durationMs, text) =>
  {
    expect(formatDuration(durationMs)).toBe(text);
  });
});

describe('formatElapsedTime', () =>
{
  it.each([
    [0, '0 s'],
    [12_999, '12 s'],
    [59_999, '59 s'],
    [65_000, '1 min 5 s'],
  ])('writes %i ms as %s', (elapsedMs, text) =>
  {
    expect(formatElapsedTime(elapsedMs)).toBe(text);
  });
});
