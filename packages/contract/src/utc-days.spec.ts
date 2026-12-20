import { describe, expect, it } from 'vitest';

import type { UtcDay } from './utc-days.ts';

import { listUtcDaysEndingAt, toUtcDay, toUtcMonth, utcDaySchema, utcMonthSchema } from './utc-days.ts';

const parseDay = (text: string): UtcDay =>
{
  return utcDaySchema.parse(text);
};

describe('utcDaySchema', () =>
{
  it.each(['2026-12-19', '2024-02-29'])('accepts %s', (text) =>
  {
    expect(utcDaySchema.safeParse(text).success).toBe(true);
  });

  it.each(['2026-12-19T00:00:00Z', '2026-2-1', '2025-02-29', '2026-13-01', ''])('refuses %j', (text) =>
  {
    expect(utcDaySchema.safeParse(text).success).toBe(false);
  });
});

describe('toUtcDay', () =>
{
  it('takes the calendar day of UTC, not of the zone of the instant', () =>
  {
    expect(toUtcDay(new Date('2026-12-31T23:59:59.999Z'))).toBe('2026-12-31');
    expect(toUtcDay(new Date('2027-01-01T00:30:00.000+01:00'))).toBe('2026-12-31');
  });
});

describe('utcMonthSchema', () =>
{
  it.each(['2026-12', '2027-01'])('accepts %s', (text) =>
  {
    expect(utcMonthSchema.safeParse(text).success).toBe(true);
  });

  it.each(['2026-13', '2026-00', '2026-1', '2026-12-19', ''])('refuses %j', (text) =>
  {
    expect(utcMonthSchema.safeParse(text).success).toBe(false);
  });
});

describe('toUtcMonth', () =>
{
  it('takes the month of the day, across a year boundary', () =>
  {
    expect(toUtcMonth(parseDay('2026-12-31'))).toBe('2026-12');
    expect(toUtcMonth(parseDay('2027-01-01'))).toBe('2027-01');
  });
});

describe('listUtcDaysEndingAt', () =>
{
  it('lists the days ending at the last day, oldest first, across a month and a year boundary', () =>
  {
    expect(listUtcDaysEndingAt(parseDay('2027-01-02'), 4)).toEqual([
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
      '2027-01-02',
    ]);
  });

  it('counts the leap day', () =>
  {
    expect(listUtcDaysEndingAt(parseDay('2024-03-01'), 3)).toEqual(['2024-02-28', '2024-02-29', '2024-03-01']);
  });

  it('lists the last day alone for a count of 1', () =>
  {
    expect(listUtcDaysEndingAt(parseDay('2026-12-19'), 1)).toEqual(['2026-12-19']);
  });

  it('lists 364 days whose first is 363 days before the last', () =>
  {
    const days = listUtcDaysEndingAt(parseDay('2026-12-19'), 364);

    expect(days).toHaveLength(364);
    expect(days[0]).toBe('2025-12-21');
    expect(days.at(-1)).toBe('2026-12-19');
  });
});
