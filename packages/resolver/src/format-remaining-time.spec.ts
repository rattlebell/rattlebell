import { describe, expect, it } from 'vitest';

import { formatRemainingTime } from './format-remaining-time.ts';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

describe('formatRemainingTime', () =>
{
  it.each([
    { remainingMs: 1, text: 'in 1 minute' },
    { remainingMs: 19 * MINUTE_MS + 1, text: 'in 20 minutes' },
    { remainingMs: 119 * MINUTE_MS, text: 'in 119 minutes' },
    { remainingMs: 2 * HOUR_MS, text: 'in 2 hours' },
    { remainingMs: 15 * HOUR_MS + 20 * MINUTE_MS, text: 'in 15 hours' },
    { remainingMs: 47 * HOUR_MS, text: 'in 47 hours' },
    { remainingMs: 48 * HOUR_MS, text: 'in 2 days' },
    { remainingMs: 57 * HOUR_MS, text: 'in 2 days' },
    { remainingMs: 71 * HOUR_MS, text: 'in 3 days' },
    { remainingMs: 2400 * HOUR_MS, text: 'in 100 days' },
  ])('says $text for $remainingMs milliseconds', ({ remainingMs, text }) =>
  {
    expect(formatRemainingTime(remainingMs)).toBe(text);
  });
});
