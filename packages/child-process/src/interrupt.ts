// Notes a SIGINT this process receives while the work runs, in place of ending by it, and answers the work whether one
// came. A child that runs meanwhile still gets it. It listens by itself, because forwardProcessSignals hands no signal
// on on Windows, where Ctrl+C reaches this process as a SIGINT too.
export const runNotingInterrupt = async <TResult>(
  runWork: (isInterrupted: () => boolean) => Promise<TResult>,
): Promise<TResult> =>
{
  let interrupted = false;
  const noteInterrupt = (): void =>
  {
    interrupted = true;
  };

  process.on('SIGINT', noteInterrupt);

  try
  {
    return await runWork(() => interrupted);
  }
  finally
  {
    process.removeListener('SIGINT', noteInterrupt);
  }
};
