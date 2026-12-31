import type { Result } from '@rattlebell/contract/errors';
import type { Stats } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';

import { constants, open } from 'node:fs/promises';

import { attemptSystemCall } from '@rattlebell/contract/system-call';

export type ProverFileFault = {
  kind: 'missing' | 'unusable';
  reason: string;
};

const findFileFault = (params: {
  stats: Stats;
  ownerUid: number;
  minBytes: number;
  maxBytes: number;
}): string | null =>
{
  if (!params.stats.isFile())
  {
    return 'it is no regular file';
  }

  if (params.stats.uid !== params.ownerUid)
  {
    return 'its file belongs to another user';
  }

  return params.stats.size >= params.minBytes && params.stats.size <= params.maxBytes
    ? null
    : `its file has ${params.stats.size} bytes, not ${params.minBytes} to ${params.maxBytes}`;
};

const formatReadFault = (code: string): string =>
{
  return `its file could not be read: ${code}`;
};

// What read makes of a file the prover left, or why there is nothing. Root opens it in a folder the checker user owns,
// where a package under check could have put a link in the place of any folder or file. So root takes a file of that user
// alone, which tells the package nothing it could not read itself.
export const readProverFile = async <T>(params: {
  filePath: string;
  ownerUid: number;
  minBytes: number;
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
      error: {
        kind: opened.error.code === 'ENOENT' ? 'missing' : 'unusable',
        reason: formatReadFault(opened.error.code),
      },
    };
  }

  const file = opened.value;
  const loaded = await attemptSystemCall(async (): Promise<Result<T, string>> =>
  {
    try
    {
      const stats = await file.stat();
      const fault = findFileFault({
        stats: stats,
        ownerUid: params.ownerUid,
        minBytes: params.minBytes,
        maxBytes: params.maxBytes,
      });

      return fault === null ? await params.read(file, stats.size) : { success: false, error: fault };
    }
    finally
    {
      await file.close();
    }
  });

  const read: Result<T, string> = loaded.success
    ? loaded.value
    : { success: false, error: formatReadFault(loaded.error.code) };

  return read.success ? read : { success: false, error: { kind: 'unusable', reason: read.error } };
};
