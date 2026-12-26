import type { ImportedToolchain } from '@rattlebell/contract/listed-toolchains';

import type { ProofKitRelease } from './release-plan.ts';

import { listProofKitReleases } from './release-plan.ts';

// The one release the registry asks for by a toolchain with a kit.
export const getSpecRelease = (toolchain: ImportedToolchain): ProofKitRelease =>
{
  const [release] = listProofKitReleases([toolchain]);

  if (release === undefined)
  {
    throw new Error('The toolchain of the spec has no proof kit.');
  }

  return release;
};
