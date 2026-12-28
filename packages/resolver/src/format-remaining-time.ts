const MILLISECONDS_PER_MINUTE = 60_000;
const MINUTES_PER_HOUR = 60;
const HOURS_PER_DAY = 24;

// Below two of a unit the smaller one is named, so a rounded number stays close to the exact time beside it.
const UNIT_MIN_COUNT = 2;

const relativeTimeFormat = new Intl.RelativeTimeFormat('en-US');

// The time from now until a later one, as a person says it: in 20 minutes, in 15 hours, in 2 days.
export const formatRemainingTime = (remainingMs: number): string =>
{
  const minutes = Math.max(1, Math.ceil(remainingMs / MILLISECONDS_PER_MINUTE));

  if (minutes < UNIT_MIN_COUNT * MINUTES_PER_HOUR)
  {
    return relativeTimeFormat.format(minutes, 'minute');
  }

  const hours = Math.round(minutes / MINUTES_PER_HOUR);

  if (hours < UNIT_MIN_COUNT * HOURS_PER_DAY)
  {
    return relativeTimeFormat.format(hours, 'hour');
  }

  return relativeTimeFormat.format(Math.round(hours / HOURS_PER_DAY), 'day');
};
