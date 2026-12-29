import type { BellError, BellResult } from '@rattlebell/contract/errors';

export const saveNewFile = (params: {
  // Absolute.
  filePath: string;
  content: string | Uint8Array;
  isReplacing: boolean;
  buildExistsError: () => BellError;
}): Promise<BellResult<null>> =>
{
  return Promise.reject(new Error(`Nothing saves ${params.filePath} yet.`));
};
