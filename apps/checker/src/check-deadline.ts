import type { ChildProcessTimeout } from '@rattlebell/child-process/child-process';

// Kept after the hard stop for the end of the processes of the checker user and the upload of the answer.
const CHECKER_RESERVE_SECONDS = 30;
// Kept after the end of the proof for the prover process to read what the tool wrote and to write its answer.
const PROVER_OUTPUT_SECONDS = 10;
// The prover process gets SIGINT this long before the hard stop and SIGKILL at the hard stop.
const PROVER_STOP_GRACE_MS = 2000;

export type CheckDeadlines = {
  // The prover process ends the proof here, and says so itself.
  proofDeadlineMs: number;
  // Nothing of the check but its end runs past it.
  hardStopMs: number;
};

export const getCheckDeadlines = (params: {
  startedAtMs: number;
  timeoutSeconds: number;
}): CheckDeadlines =>
{
  const hardStopMs = params.startedAtMs + (params.timeoutSeconds - CHECKER_RESERVE_SECONDS) * 1000;

  return { proofDeadlineMs: hardStopMs - PROVER_OUTPUT_SECONDS * 1000, hardStopMs: hardStopMs };
};

// The timeout of the prover process, whose SIGKILL lands at the hard stop; null once the hard stop leaves no grace.
export const getProverTimeout = (params: {
  hardStopMs: number;
  nowMs: number;
}): ChildProcessTimeout | null =>
{
  const msLeft = params.hardStopMs - params.nowMs;

  if (msLeft <= PROVER_STOP_GRACE_MS)
  {
    return null;
  }

  return { afterMs: msLeft - PROVER_STOP_GRACE_MS, graceMs: PROVER_STOP_GRACE_MS };
};
