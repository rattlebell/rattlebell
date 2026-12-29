import { interceptProcessSignals } from './child-process.ts';

// Notes a SIGINT this process receives while the work runs, in place of ending by it, and answers the work whether one
// came. A child that runs meanwhile still gets it.
export const runNotingInterrupt = async <TResult>(
  runWork: (isInterrupted: () => boolean) => Promise<TResult>,
): Promise<TResult> =>
{
  let interrupted = false;
  const stopNoting = interceptProcessSignals(['SIGINT'], () =>
  {
    interrupted = true;
  });

  try
  {
    return await runWork(() => interrupted);
  }
  finally
  {
    stopNoting();
  }
};
