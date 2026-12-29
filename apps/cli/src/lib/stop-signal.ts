const STOP_SIGNALS: NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP'];

// Takes the first of each signal that asks this process to stop in place of ending by it, and aborts the answered signal
// then. The same signal again, as of a person who presses Ctrl+C twice, ends the process at once; another one does not,
// since a client can send SIGTERM a moment after SIGINT, while the children still end. Not through
// forwardProcessSignals, which drops each signal on Windows, where Ctrl+C is a SIGINT here too.
export const catchFirstStopSignal = (): AbortSignal =>
{
  const abortController = new AbortController();

  for (const signal of STOP_SIGNALS)
  {
    process.once(signal, () =>
    {
      abortController.abort();
    });
  }

  return abortController.signal;
};
