// The fetch given, whose requests end with the signal as well as with the one their caller gives.
export const buildEndingFetch = (startRequest: typeof fetch, signal: AbortSignal): typeof fetch =>
{
  return (input, init) =>
  {
    const callerSignal = init?.signal ?? (input instanceof Request ? input.signal : null);
    const signals = callerSignal === null ? [signal] : [signal, callerSignal];

    return startRequest(input, { ...init, signal: AbortSignal.any(signals) });
  };
};
