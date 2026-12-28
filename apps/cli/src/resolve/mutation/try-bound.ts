export type TryBound = {
  timeoutSeconds: number;
  // Whether the end of the run leaves the try less than its full time, so that running out of it says nothing.
  isCutByRun: boolean;
};

const BASE_PROOF_MAX_FACTOR = 5;
const FULL_TRY_MIN_SECONDS = 60;
const TRY_MIN_SECONDS = 1;

// How long one try of a batch may take, in whole seconds, by the proof of the unchanged project and by what is left of
// the run. null where no time is left for a try.
export const getTryBound = (params: { baseProofSeconds: number; leftSeconds: number; }): TryBound | null =>
{
  if (params.leftSeconds < TRY_MIN_SECONDS)
  {
    return null;
  }

  const fullSeconds = Math.max(Math.ceil(params.baseProofSeconds * BASE_PROOF_MAX_FACTOR), FULL_TRY_MIN_SECONDS);
  const leftSeconds = Math.floor(params.leftSeconds);

  return { timeoutSeconds: Math.min(fullSeconds, leftSeconds), isCutByRun: leftSeconds < fullSeconds };
};
