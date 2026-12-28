import type { Result } from './errors.ts';

export type SystemError = Error & { code: string; };

export const isSystemError = (error: unknown): error is SystemError =>
{
  return error instanceof Error && 'code' in error && typeof error.code === 'string';
};

// Answers an error of the system as a value; one without a system code is a bug and stays thrown.
export const attemptSystemCall = async <T>(call: () => Promise<T>): Promise<Result<T, SystemError>> =>
{
  try
  {
    return { success: true, value: await call() };
  }
  catch (e)
  {
    if (!isSystemError(e))
    {
      throw e;
    }

    return { success: false, error: e };
  }
};

// Answers null where the system answers one of the codes, such as ENOENT for an entry already gone; every other error
// stays thrown.
export const tolerateSystemCodes = async <T>(
  toleratedSystemCodes: string[],
  call: () => Promise<T>,
): Promise<T | null> =>
{
  const outcome = await attemptSystemCall(call);

  if (outcome.success)
  {
    return outcome.value;
  }

  if (toleratedSystemCodes.includes(outcome.error.code))
  {
    return null;
  }

  throw outcome.error;
};
