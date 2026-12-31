import type { Result } from '@rattlebell/contract/errors';
import type { Integrity } from '@rattlebell/contract/versions';

import type { ProverFileFault } from './prover-file.ts';

import { computeIntegrity } from '@rattlebell/archive/integrity';
import { PACKAGE_PROGRAM_MAX_BYTES } from '@rattlebell/contract/limits';

import { readProverFile } from './prover-file.ts';

const formatSizeFault = (sizeBytes: number): string =>
{
  return `its file has ${sizeBytes} bytes, not 1 to ${PACKAGE_PROGRAM_MAX_BYTES}`;
};

const formatFileFault = (fault: ProverFileFault): string =>
{
  switch (fault.kind)
  {
    case 'missing':
      return 'its file could not be read: ENOENT';
    case 'too-large':
      return formatSizeFault(fault.sizeBytes);
    case 'unusable':
      return fault.reason;
  }
};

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
    maxBytes: PACKAGE_PROGRAM_MAX_BYTES,
    read: async (file, sizeBytes): Promise<Result<Buffer, string>> =>
    {
      if (sizeBytes === 0)
      {
        return { success: false, error: formatSizeFault(sizeBytes) };
      }

      const bytes = await file.readFile();

      return computeIntegrity(bytes) === params.integrity
        ? { success: true, value: bytes }
        : { success: false, error: 'its file is not the one the proof is of' };
    },
  });

  return loaded.success ? loaded : { success: false, error: formatFileFault(loaded.error) };
};
