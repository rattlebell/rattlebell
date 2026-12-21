import type { Integrity } from '@rattlebell/contract/versions';

// The proof kit the store holds at the place of a toolchain.
export type StandingProofKit = {
  // null when its record holds no integrity.
  recordedIntegrity: Integrity | null;
  // false when it lacks a path a verified build needs.
  isComplete: boolean;
};

export type ProofKitState = 'none' | 'not-installed' | 'installed' | 'outdated' | 'incomplete' | 'unlisted';

// A kit the registry lists none for is unlisted whatever it holds, since no listed kit can mend it; among the listed,
// an incomplete kit is incomplete whatever its record says.
export const findProofKitState = (params: {
  // null when the registry lists no proof kit for the toolchain.
  listedIntegrity: Integrity | null;
  // null when no kit stands.
  standing: StandingProofKit | null;
}): ProofKitState =>
{
  if (params.standing === null)
  {
    return params.listedIntegrity === null ? 'none' : 'not-installed';
  }

  if (params.listedIntegrity === null)
  {
    return 'unlisted';
  }

  if (!params.standing.isComplete)
  {
    return 'incomplete';
  }

  if (params.standing.recordedIntegrity !== params.listedIntegrity)
  {
    return 'outdated';
  }

  return 'installed';
};
