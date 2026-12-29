const STOP_SIGNALS: NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP'];

// Takes the first signal that asks this process to stop in place of ending by it, and aborts the answered signal then.
// From there on the process ends by the next one at once. Not through forwardProcessSignals, which drops each signal on
// Windows, where Ctrl+C is a SIGINT here too.
export const catchFirstStopSignal = (): AbortSignal =>
{
  const abortController = new AbortController();

  const noteStop = (): void =>
  {
    for (const signal of STOP_SIGNALS)
    {
      process.removeListener(signal, noteStop);
    }

    abortController.abort();
  };

  for (const signal of STOP_SIGNALS)
  {
    process.on(signal, noteStop);
  }

  return abortController.signal;
};
