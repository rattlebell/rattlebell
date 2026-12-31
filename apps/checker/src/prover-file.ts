import type { Result } from '@rattlebell/contract/errors';
import type { Stats } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';

import { constants, open } from 'node:fs/promises';

import { attemptSystemCall } from '@rattlebell/contract/system-call';

type ProverFileFaultMissing = {
  kind: 'missing';
};

type ProverFileFaultTooLarge = {
  kind: 'too-large';
  sizeBytes: number;
  reason: string;
};

type ProverFileFaultUnusable = {
  kind: 'unusable';
  reason: string;
};

export type ProverFileFault = ProverFileFaultMissing | ProverFileFaultTooLarge | ProverFileFaultUnusable;

const findFileFault = (stats: Stats, ownerUid: number, maxBytes: number): ProverFileFault | null =>
{
  if (!stats.isFile())
  {
    return { kind: 'unusable', reason: 'it is no regular file' };
  }

  if (stats.uid !== ownerUid)
  {
    return { kind: 'unusable', reason: 'its file belongs to another user' };
  }

  return stats.size <= maxBytes
    ? null
    : {
      kind: 'too-large',
      sizeBytes: stats.size,
      reason: `its file has ${stats.size} bytes, more than ${maxBytes}`,
    };
};

const buildUnreadableFault = (code: string): ProverFileFault =>
{
  return { kind: 'unusable', reason: `its file could not be read: ${code}` };
};

// What read makes of a file the prover left, or why there is nothing. Root opens it in a folder the checker user owns,
// where a package under check could have put a link in the place of any folder or file. So root takes a file of that user
// alone, which tells the package nothing it could not read itself.
export const readProverFile = async <T>(params: {
  filePath: string;
  ownerUid: number;
  maxBytes: number;
  // The file is closed once it ends. A reason it answers makes the file unusable.
  read: (file: FileHandle, sizeBytes: number) => Promise<Result<T, string>>;
}): Promise<Result<T, ProverFileFault>> =>
{
  const opened = await attemptSystemCall(() =>
  {
    // Without O_NONBLOCK the open would wait for the writer of a pipe.
    return open(params.filePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  });

  if (!opened.success)
  {
    return {
      success: false,
      error: opened.error.code === 'ENOENT' ? { kind: 'missing' } : buildUnreadableFault(opened.error.code),
    };
  }

  const file = opened.value;
  const loaded = await attemptSystemCall(async (): Promise<Result<T, ProverFileFault>> =>
  {
    try
    {
      const stats = await file.stat();
      const fault = findFileFault(stats, params.ownerUid, params.maxBytes);

      if (fault !== null)
      {
        return { success: false, error: fault };
      }

      const read = await params.read(file, stats.size);

      return read.success ? read : { success: false, error: { kind: 'unusable', reason: read.error } };
    }
    finally
    {
      await file.close();
    }
  });

  return loaded.success ? loaded.value : { success: false, error: buildUnreadableFault(loaded.error.code) };
};
