// Notes a SIGINT this process receives while the work runs, in place of ending by it, and answers the work whether one
// came. A child that runs meanwhile still gets it.
export const runNotingInterrupt = async <TResult>(
  runWork: (isInterrupted: () => boolean) => Promise<TResult>,
): Promise<TResult> =>
{
  let interrupted = false;
  const noteInterrupt = (): void =>
  {
    interrupted = true;
  };

  // Not through forwardProcessSignals, which drops each signal on Windows, where Ctrl+C is a SIGINT here too.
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
