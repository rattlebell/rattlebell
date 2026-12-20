import { lstat } from 'node:fs/promises';

// By lstat, so a link whose target is gone counts as present.
export const isPathPresent = async (path: string): Promise<boolean> =>
{
  try
  {
    await lstat(path);

    return true;
  }
  catch
  {
    return false;
  }
};
