import { stopSignals } from '@rattlebell/child-process/interrupt';

// The first of each stop signal aborts the answered signal in place of ending this process; the same one again, as of a
// person who presses Ctrl+C twice, ends it at once. Another one does not, since a client can send SIGTERM a moment
// after SIGINT, while the children still end.
export const catchFirstStopSignal = (): AbortSignal =>
{
  const abortController = new AbortController();

  for (const signal of stopSignals)
  {
    // Not through forwardProcessSignals, which drops each signal on Windows, where Ctrl+C is a SIGINT here too.
    process.once(signal, () =>
    {
      abortController.abort();
    });
  }

  return abortController.signal;
};
