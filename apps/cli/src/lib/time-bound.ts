const MILLISECONDS_PER_SECOND = 1000;

// Counts from this call on. The function it answers gives the seconds left, below 0 once the time is over.
export const startTimeBound = (now: () => Date, timeoutSeconds: number): () => number =>
{
  const startedAtMs = now().getTime();

  return () =>
  {
    return timeoutSeconds - (now().getTime() - startedAtMs) / MILLISECONDS_PER_SECOND;
  };
};

// As a timeout of the proof system, which takes whole seconds and at least one.
export const toWholeSeconds = (leftSeconds: number): number =>
{
  return Math.max(1, Math.floor(leftSeconds));
};
