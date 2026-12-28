import { describe, expect, it } from 'vitest';

import { formatRelativeTime } from './format-relative-time.ts';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

describe('formatRelativeTime', () =>
{
  it.each([
    { differenceMs: 1, text: 'in 1 minute' },
    { differenceMs: 19 * MINUTE_MS + 1, text: 'in 20 minutes' },
    { differenceMs: 119 * MINUTE_MS, text: 'in 119 minutes' },
    { differenceMs: 2 * HOUR_MS, text: 'in 2 hours' },
    { differenceMs: 15 * HOUR_MS + 20 * MINUTE_MS, text: 'in 15 hours' },
    { differenceMs: 47 * HOUR_MS, text: 'in 47 hours' },
    { differenceMs: 48 * HOUR_MS, text: 'in 2 days' },
    { differenceMs: 57 * HOUR_MS, text: 'in 2 days' },
    { differenceMs: 71 * HOUR_MS, text: 'in 3 days' },
    { differenceMs: 2400 * HOUR_MS, text: 'in 100 days' },
    { differenceMs: 0, text: '1 minute ago' },
    { differenceMs: -1, text: '1 minute ago' },
    { differenceMs: -119 * MINUTE_MS, text: '119 minutes ago' },
    { differenceMs: -47 * HOUR_MS, text: '47 hours ago' },
    { differenceMs: -192 * HOUR_MS, text: '8 days ago' },
  ])('says $text for $differenceMs milliseconds', ({ differenceMs, text }) =>
  {
    expect(formatRelativeTime(differenceMs)).toBe(text);
  });
});
