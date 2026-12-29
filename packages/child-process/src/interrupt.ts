// Aborts the controller at a SIGINT this process receives while the work runs, in place of ending by it. A child that
// runs meanwhile still gets the signal. For work whose requests carry the signal of a controller from before.
export const runAbortingOnInterrupt = async <TResult>(
  interrupt: AbortController,
  runWork: () => Promise<TResult>,
): Promise<TResult> =>
{
  const abortWork = (): void =>
  {
    interrupt.abort();
  };

  // Not through forwardProcessSignals, which drops each signal on Windows, where Ctrl+C is a SIGINT here too.
  process.on('SIGINT', abortWork);

  try
  {
    return await runWork();
  }
  finally
  {
    process.removeListener('SIGINT', abortWork);
  }
};

// The same for work that asks whether a SIGINT came.
export const runNotingInterrupt = <TResult>(
  runWork: (isInterrupted: () => boolean) => Promise<TResult>,
): Promise<TResult> =>
{
  const interrupt = new AbortController();

  return runAbortingOnInterrupt(interrupt, () => runWork(() => interrupt.signal.aborted));
};
