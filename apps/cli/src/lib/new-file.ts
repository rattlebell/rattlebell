import type { BellError, BellResult } from '@rattlebell/contract/errors';

import { createFileWhole, replaceFileWhole } from './file-system.ts';

// A file bell makes for a person, which replaces none that stands at the path unless isReplacing says so.
export const saveNewFile = async (params: {
  // Absolute.
  filePath: string;
  content: string | Uint8Array;
  isReplacing: boolean;
  buildExistsError: () => BellError;
}): Promise<BellResult<null>> =>
{
  if (params.isReplacing)
  {
    return replaceFileWhole({ filePath: params.filePath, content: params.content });
  }

  const created = await createFileWhole({ filePath: params.filePath, content: params.content });

  if (!created.success)
  {
    return created;
  }

  if (created.value === 'exists')
  {
    return { success: false, error: params.buildExistsError() };
  }

  return { success: true, value: null };
};
