import { constants, open } from 'node:fs/promises';

import type { BellResult } from '@rattlebell/contract/errors';
import type { Integrity } from '@rattlebell/contract/versions';

import { buildStreamIntegrityHasher } from '@rattlebell/archive/integrity';

import { attemptFileSystemCall } from './file-system.ts';

// Refuses to open a link that took the place of the file since the caller looked.
export const loadFileIntegrity = async (filePath: string, action: string): Promise<BellResult<Integrity>> =>
{
  return attemptFileSystemCall({
    action: action,
    path: filePath,
    call: async () =>
    {
      const file = await open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW);

      try
      {
        const hasher = buildStreamIntegrityHasher();
        const buffer = Buffer.alloc(64 * 1024);

        for (;;)
        {
          const { bytesRead } = await file.read(buffer);

          if (bytesRead === 0)
          {
            return hasher.finish().integrity;
          }

          hasher.update(buffer.subarray(0, bytesRead));
        }
      }
      finally
      {
        await file.close();
      }
    },
  });
};
