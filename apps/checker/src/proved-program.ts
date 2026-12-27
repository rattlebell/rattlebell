import type { Result } from '@rattlebell/contract/errors';
import type { Integrity } from '@rattlebell/contract/versions';
import type { Stats } from 'node:fs';

import { constants, open } from 'node:fs/promises';

import { computeIntegrity } from '@rattlebell/archive/integrity';
import { PACKAGE_PROGRAM_MAX_BYTES } from '@rattlebell/contract/limits';
import { attemptSystemCall } from '@rattlebell/contract/system-call';

const findFileFault = (stats: Stats, ownerUid: number): string | null =>
{
  if (!stats.isFile())
  {
    return 'it is no regular file';
  }

  if (stats.uid !== ownerUid)
  {
    return 'its file belongs to another user';
  }

  return stats.size > 0 && stats.size <= PACKAGE_PROGRAM_MAX_BYTES
    ? null
    : `its file has ${stats.size} bytes, not 1 to ${PACKAGE_PROGRAM_MAX_BYTES}`;
};

// The bytes of a proved program, or why there are none. Root reads it from a folder the checker user owns, where a
// package under check could have put a link in the place of any folder or file. So root takes a file of that user
// alone, which tells the package nothing it could not read itself, and takes its bytes for the program only where they
// have the integrity the proof said.
export const loadProvedProgram = async (params: {
  filePath: string;
  ownerUid: number;
  integrity: Integrity;
}): Promise<Result<Buffer, string>> =>
{
  const loaded = await attemptSystemCall(async (): Promise<Result<Buffer, string>> =>
  {
    // Without O_NONBLOCK the open would wait for the writer of a pipe.
    const file = await open(params.filePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);

    try
    {
      const fault = findFileFault(await file.stat(), params.ownerUid);

      return fault === null ? { success: true, value: await file.readFile() } : { success: false, error: fault };
    }
    finally
    {
      await file.close();
    }
  });

  if (!loaded.success)
  {
    return { success: false, error: `its file could not be read: ${loaded.error.code}` };
  }

  if (!loaded.value.success || computeIntegrity(loaded.value.value) === params.integrity)
  {
    return loaded.value;
  }

  return { success: false, error: 'its file is not the one the proof is of' };
};
