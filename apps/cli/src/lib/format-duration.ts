const MILLISECONDS_PER_SECOND = 1000;
const SECONDS_PER_MINUTE = 60;

const formatMinutes = (seconds: number): string =>
{
  return `${Math.floor(seconds / SECONDS_PER_MINUTE)} min ${seconds % SECONDS_PER_MINUTE} s`;
};

// How long something took: 58.9 s, and from a minute on 2 min 5 s.
export const formatDuration = (durationMs: number): string =>
{
  const secondsText = (durationMs / MILLISECONDS_PER_SECOND).toFixed(1);

  // Decided on the rounded text, so 59.96 seconds never read as 60.0 s.
  return Number(secondsText) < SECONDS_PER_MINUTE
    ? `${secondsText} s`
    : formatMinutes(Math.round(durationMs / MILLISECONDS_PER_SECOND));
};

// How long something runs by now, in whole seconds that have passed.
export const formatElapsedTime = (elapsedMs: number): string =>
{
  const seconds = Math.floor(elapsedMs / MILLISECONDS_PER_SECOND);

  return seconds < SECONDS_PER_MINUTE ? `${seconds} s` : formatMinutes(seconds);
};
