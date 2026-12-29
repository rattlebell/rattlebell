const MILLISECONDS_PER_MINUTE = 60_000;
const MINUTES_PER_HOUR = 60;
const HOURS_PER_DAY = 24;

// Below two of a unit the smaller one is named, so a rounded number stays close to the exact time beside it.
const UNIT_MIN_COUNT = 2;

let relativeTimeFormat: Intl.RelativeTimeFormat | undefined;

// The time from now until another one, as a person says it: in 20 minutes, in 15 hours, 2 days ago. An offset of 0 or
// below lies in the past.
export const formatRelativeTime = (offsetMs: number): string =>
{
  relativeTimeFormat ??= new Intl.RelativeTimeFormat('en-US');

  const isPast = offsetMs <= 0;
  const direction = isPast ? -1 : 1;
  // An age is never said longer than it is, so a version just below a minimum age does not read as one that reached it.
  const roundCount = isPast ? Math.floor : Math.round;
  const minutes = Math.max(1, Math.abs(Math.ceil(offsetMs / MILLISECONDS_PER_MINUTE)));

  if (minutes < UNIT_MIN_COUNT * MINUTES_PER_HOUR)
  {
    return relativeTimeFormat.format(direction * minutes, 'minute');
  }

  const hours = roundCount(minutes / MINUTES_PER_HOUR);

  if (hours < UNIT_MIN_COUNT * HOURS_PER_DAY)
  {
    return relativeTimeFormat.format(direction * hours, 'hour');
  }

  return relativeTimeFormat.format(direction * roundCount(hours / HOURS_PER_DAY), 'day');
};
