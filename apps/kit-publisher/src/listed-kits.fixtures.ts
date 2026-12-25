import type { ListedProofKit } from '@rattlebell/contract/toolchains';

import { computeIntegrity } from '@rattlebell/archive/integrity';
import { rattleRevisionSchema } from '@rattlebell/contract/toolchains';

// A listed kit whose archive is the bytes given, for the commit of 40 times the digit.
export const buildSpecKit = (rattleDigit: string, archiveBytes: Buffer): ListedProofKit =>
{
  return {
    target: 'x86_64-linux',
    rattle: rattleRevisionSchema.parse(rattleDigit.repeat(40)),
    proofKitIntegrity: computeIntegrity(archiveBytes),
    sizeBytes: archiveBytes.length,
  };
};
