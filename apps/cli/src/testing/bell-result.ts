import type { BellResult } from '@rattlebell/contract/errors';

// The value of a result a spec expects to succeed; a failure ends the spec with the error it carries.
export const getSpecValue = <TValue>(result: BellResult<TValue>): TValue =>
{
  if (!result.success)
  {
    throw new Error(`Expected a value, got ${result.error.code}: ${result.error.message}`);
  }

  return result.value;
};
