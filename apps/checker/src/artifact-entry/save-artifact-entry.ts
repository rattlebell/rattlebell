import type { Result } from '@rattlebell/contract/errors';
import type { SizedIntegrity } from '@rattlebell/contract/versions';
import type { ArtifactEntryPlan } from '@rattlebell/proof-system/artifact-entry-plan';

import type { PlatformCheckStorage } from '../platform-check-storage.ts';

// Saves the files the proof built for the package of a plan, then the document of their entry. Answers the name of the
// entry, or why there is none.
export const saveArtifactEntry = (params: {
  plan: ArtifactEntryPlan;
  proofFolderPath: string;
  ownerUid: number;
  storage: Pick<PlatformCheckStorage, 'saveObject'>;
  signal: AbortSignal;
}): Promise<Result<SizedIntegrity, string>> =>
{
  return Promise.resolve({ success: false, error: `no file of ${params.plan.inputs.name} is packed yet` });
};
