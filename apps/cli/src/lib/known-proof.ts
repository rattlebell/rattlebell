import type { Integrity } from '@rattlebell/contract/versions';
import type { ProofOutcome } from '@rattlebell/proof-system/proof-system';

import type { ReportCommandEvent } from '../command.ts';
import type { KnownProof } from '../resolve/known-proof.ts';
import type { PackageStore } from './store.ts';

// Keeps the answers of a proof for a later command that proves nothing itself. What goes wrong is a notice, since the
// proof stands without it.
export const rememberProof = async (params: {
  store: Pick<PackageStore, 'loadKnownProof' | 'saveKnownProof'>;
  projectFolderPath: string;
  provedBy: KnownProof['provedBy'];
  outcome: Pick<ProofOutcome, 'crates' | 'proofInputDigest'>;
  report: ReportCommandEvent;
}): Promise<void> =>
{
  await Promise.resolve();

  throw new Error(`Nothing remembers the proof of ${params.provedBy} yet.`);
};

// The proof of the very sources the digest is of; null where bell knows none that accepted a package.
export const findKnownProof = async (params: {
  store: Pick<PackageStore, 'loadKnownProof'>;
  projectFolderPath: string;
  proofInputDigest: Integrity;
}): Promise<KnownProof | null> =>
{
  await Promise.resolve();

  throw new Error(`Nothing finds the proof of ${params.proofInputDigest} yet.`);
};
