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
