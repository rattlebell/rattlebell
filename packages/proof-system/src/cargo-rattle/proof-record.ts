import type { Result } from '@rattlebell/contract/errors';

import { parseJsonText } from '@rattlebell/contract/json-text';
import { z } from 'zod';

// Relative to the target folder of the tool. The tool writes it after a proof, for a person to read, and it is no result
// by itself; it alone names the crates the verdict of the run covers.
export const PROOF_RECORD_PATH = 'prove/record.json';

const PROOF_RECORD_FORMAT = 1;

const proofRecordSchema = z.object({
  format: z.literal(PROOF_RECORD_FORMAT),
  compiler_sha256: z.string().regex(/^[0-9a-f]{64}$/u),
  programs: z.record(z.string(), z.object({ crates: z.array(z.string()) })),
});

export type ProofRecord = {
  // Of the executable of the compiler, in hex.
  compilerDigest: string;
  // The crates of each program it proved.
  programs: { name: string; crateNames: string[]; }[];
};

// Fails with the cause for which the text is no record this reader knows; null stands for a file that is missing.
export const parseProofRecord = (text: string | null): Result<ProofRecord, string> =>
{
  if (text === null)
  {
    return { success: false, error: 'the tool wrote no record of the proof' };
  }

  const record = proofRecordSchema.safeParse(parseJsonText(text));

  if (!record.success)
  {
    return { success: false, error: 'the record of the proof has a form that is not known' };
  }

  return {
    success: true,
    value: {
      compilerDigest: record.data.compiler_sha256,
      programs: Object.entries(record.data.programs).map(([name, program]) =>
      {
        return { name: name, crateNames: program.crates };
      }),
    },
  };
};
