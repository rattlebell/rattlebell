import type { Result } from '@rattlebell/contract/errors';

import { parseJsonText } from '@rattlebell/contract/json-text';
import { sha256HexDigestExpression } from '@rattlebell/contract/versions';
import { z } from 'zod';

// Relative to the target folder of the tool. The tool writes it after a proof, for a person to read, and it is no result
// by itself; it alone names the crates the verdict of the run covers.
export const PROOF_RECORD_PATH = 'prove/record.json';

// Relative to the target folder too, where the tool leaves each program it proved, by the name of its crate.
export const PROVED_PROGRAMS_PATH = 'prove/bin';

// Relative to the target folder too, where the tool leaves the files it made of each crate, in a folder of its name.
export const MADE_CRATES_PATH = 'prove/crates';

const PROOF_RECORD_FORMAT = 1;

const proofRecordSchema = z.object({
  format: z.literal(PROOF_RECORD_FORMAT),
  // Of the executable of the compiler, in hex.
  compiler_sha256: z.string().regex(sha256HexDigestExpression),
  // By the name of its crate, each program it proved.
  programs: z.record(
    z.string(),
    z.object({
      crates: z.array(z.string()),
      // The SHA-256 of the file of the program, in hex.
      verdict: z.string().regex(sha256HexDigestExpression),
    }),
  ),
});

export type ProofRecord = z.output<typeof proofRecordSchema>;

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

  return { success: true, value: record.data };
};
