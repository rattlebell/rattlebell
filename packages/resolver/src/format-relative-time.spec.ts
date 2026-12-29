import { describe, expect, it } from 'vitest';

import { formatRelativeTime } from './format-relative-time.ts';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

describe('formatRelativeTime', () =>
{
  it.each([
    { offsetMs: 1, text: 'in 1 minute' },
    { offsetMs: 19 * MINUTE_MS + 1, text: 'in 20 minutes' },
    { offsetMs: 119 * MINUTE_MS, text: 'in 119 minutes' },
    { offsetMs: 2 * HOUR_MS, text: 'in 2 hours' },
    { offsetMs: 15 * HOUR_MS + 20 * MINUTE_MS, text: 'in 15 hours' },
    { offsetMs: 47 * HOUR_MS, text: 'in 47 hours' },
    { offsetMs: 48 * HOUR_MS, text: 'in 2 days' },
    { offsetMs: 57 * HOUR_MS, text: 'in 2 days' },
    { offsetMs: 71 * HOUR_MS, text: 'in 3 days' },
    { offsetMs: 2400 * HOUR_MS, text: 'in 100 days' },
    { offsetMs: 0, text: '1 minute ago' },
    { offsetMs: -1, text: '1 minute ago' },
    { offsetMs: -20 * MINUTE_MS + 1, text: '19 minutes ago' },
    { offsetMs: -3 * HOUR_MS - 50 * MINUTE_MS, text: '3 hours ago' },
    { offsetMs: -72 * HOUR_MS + 1, text: '2 days ago' },
    { offsetMs: -72 * HOUR_MS, text: '3 days ago' },
  ])('says $text for $offsetMs milliseconds', ({ offsetMs, text }) =>
  {
    expect(formatRelativeTime(offsetMs)).toBe(text);
  });
});
