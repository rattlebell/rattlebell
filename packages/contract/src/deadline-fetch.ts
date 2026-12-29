// A fetch whose every request ends after the time given, its body included: past it, the read of the body fails.
export const createDeadlineFetch = (afterMs: number): typeof fetch =>
{
  return (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(afterMs) });
};
