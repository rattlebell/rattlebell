// A fetch whose every request ends after the time given, its body included: past it, the read of the body fails.
export const createDeadlineFetch = (afterMs: number): typeof fetch =>
{
  return (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(afterMs) });
};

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

// A redirect would hand what the request carries, such as a token or a signed address, to a host the registry did not
// name.
export const forbidRedirects = (fetchFile: typeof fetch): typeof fetch =>
{
  return (input, init) =>
  {
    return fetchFile(input, { ...init, redirect: 'error' });
  };
};
