import type { BellError, BellResult } from '@rattlebell/contract/errors';

// For a spec that replaces a write.
export const specWriteError: BellError = {
  code: 'file-system-failed',
  message: 'rattlebell could not write the file: the file system answered ENOSPC.',
  fix: 'Free some space, then run the same bell command again.',
};

// The value of a result a spec expects to succeed; a failure ends the spec with the error it carries.
export const getSpecValue = <TValue>(result: BellResult<TValue>): TValue =>
{
  if (!result.success)
  {
    throw new Error(`Expected a value, got ${result.error.code}: ${result.error.message}`);
  }

  return result.value;
};

// The error of a result a spec expects to fail; a success ends the spec with the value it carries.
export const getSpecError = <TValue>(result: BellResult<TValue>): BellError =>
{
  if (result.success)
  {
    throw new Error(`Expected an error, got ${JSON.stringify(result.value)}`);
  }

  return result.error;
};
