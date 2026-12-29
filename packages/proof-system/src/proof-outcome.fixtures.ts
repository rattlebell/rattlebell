import type { ProofOutcome } from './proof-system.ts';

export const buildSpecProofOutcome = (fields: Partial<ProofOutcome> = {}): ProofOutcome =>
{
  return {
    programs: [],
    crates: [],
    findings: { entries: [], isComplete: true },
    proofInputDigest: null,
    ...fields,
  };
};
