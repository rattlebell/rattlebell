import type { Result } from '@rattlebell/contract/errors';
import type { Integrity } from '@rattlebell/contract/versions';

import { computeIntegrity } from '@rattlebell/archive/integrity';
import { PACKAGE_PROGRAM_MAX_BYTES } from '@rattlebell/contract/limits';

import { readProverFile } from './prover-file.ts';

// The bytes of a proved program, or why there are none. They are the program only where they have the integrity the proof
// said.
export const loadProvedProgram = async (params: {
  filePath: string;
  ownerUid: number;
  integrity: Integrity;
}): Promise<Result<Buffer, string>> =>
{
  const loaded = await readProverFile({
    filePath: params.filePath,
    ownerUid: params.ownerUid,
    minBytes: 1,
    maxBytes: PACKAGE_PROGRAM_MAX_BYTES,
    read: async (file): Promise<Result<Buffer, string>> =>
    {
      const bytes = await file.readFile();

      return computeIntegrity(bytes) === params.integrity
        ? { success: true, value: bytes }
        : { success: false, error: 'its file is not the one the proof is of' };
    },
  });

  return loaded.success ? loaded : { success: false, error: loaded.error.reason };
};
