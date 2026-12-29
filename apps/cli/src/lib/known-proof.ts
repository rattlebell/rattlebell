import type { Integrity } from '@rattlebell/contract/versions';
import type { ProofOutcome } from '@rattlebell/proof-system/proof-system';

import type { ReportCommandEvent } from '../command.ts';
import type { KnownProof } from '../resolve/known-proof.ts';
import type { PackageStore } from './store.ts';

import { isDeepStrictEqual } from 'node:util';

import { chooseKnownProof, listAcceptedNames } from '../resolve/known-proof.ts';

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
  if (params.outcome.proofInputDigest === null)
  {
    return;
  }

  const latest: KnownProof = {
    proofInputDigest: params.outcome.proofInputDigest,
    provedBy: params.provedBy,
    packages: params.outcome.crates,
  };
  const recorded = await params.store.loadKnownProof(params.projectFolderPath);
  const chosen = recorded === null ? latest : chooseKnownProof(recorded, latest);

  if (isDeepStrictEqual(chosen, recorded))
  {
    return;
  }

  const saved = await params.store.saveKnownProof(params.projectFolderPath, chosen);

  if (!saved.success)
  {
    params.report({ kind: 'notice', text: saved.error.message });
  }
};

// The proof of the very sources the digest is of; null where bell knows none that accepted a package.
export const findKnownProof = async (params: {
  store: Pick<PackageStore, 'loadKnownProof'>;
  projectFolderPath: string;
  proofInputDigest: Integrity;
}): Promise<KnownProof | null> =>
{
  const recorded = await params.store.loadKnownProof(params.projectFolderPath);

  if (recorded === null || recorded.proofInputDigest !== params.proofInputDigest)
  {
    return null;
  }

  return listAcceptedNames(recorded.packages).length > 0 ? recorded : null;
};
