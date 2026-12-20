import { z } from 'zod';

const MS_PER_DAY = 24 * 60 * 60 * 1000;
// The length of yyyy-mm, the month of a UTC day.
const UTC_MONTH_LENGTH = 7;

// A calendar day of UTC as yyyy-mm-dd, whose text sorts in the order of the days.
export const utcDaySchema = z.iso.date().brand<'UtcDay'>();

export type UtcDay = z.infer<typeof utcDaySchema>;

// A calendar month of UTC as yyyy-mm, whose text sorts in the order of the months.
export const utcMonthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/u).brand<'UtcMonth'>();

export type UtcMonth = z.infer<typeof utcMonthSchema>;

export const toUtcDay = (instant: Date): UtcDay =>
{
  return utcDaySchema.parse(instant.toISOString().slice(0, 10));
};

export const toUtcMonth = (day: UtcDay): UtcMonth =>
{
  return utcMonthSchema.parse(day.slice(0, UTC_MONTH_LENGTH));
};

// The count days that end at lastDay, the oldest first.
export const listUtcDaysEndingAt = (lastDay: UtcDay, count: number): UtcDay[] =>
{
  // A date of the form yyyy-mm-dd parses as midnight of UTC.
  const lastDayMs = Date.parse(lastDay);

  return Array.from({ length: count }, (_, index) =>
  {
    return toUtcDay(new Date(lastDayMs - (count - 1 - index) * MS_PER_DAY));
  });
};
