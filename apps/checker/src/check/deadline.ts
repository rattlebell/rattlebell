import type { ChildProcessTimeout } from '@rattlebell/child-process/child-process';

// Kept after the hard stop for the end of the processes of the checker user and the upload of the answer.
const CHECKER_RESERVE_SECONDS = 30;
// Kept after the end of the proof for the prover process to read what the tool wrote and to write its answer.
const PROVER_OUTPUT_SECONDS = 10;
// A process of the checker user has this long between SIGINT and SIGKILL, which never lands past the hard stop.
const PROCESS_STOP_GRACE_MS = 2000;
// The crate list unpacks the tarballs and reads the sources, which takes a moment and no proof.
const CRATE_LIST_MAX_MS = 10_000;
// An entry changes no answer, so it neither starts close to the hard stop nor holds the answer back for long.
const ARTIFACT_ENTRY_MIN_MS = 60_000;
const ARTIFACT_ENTRY_MAX_MS = 5 * 60_000;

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

export type HardStopDistance = {
  hardStopMs: number;
  nowMs: number;
};

// The timeout of a process that runs for at most maxMs; null once the hard stop leaves no grace.
const getProcessTimeout = (distance: HardStopDistance, maxMs: number): ChildProcessTimeout | null =>
{
  const msBeforeGrace = distance.hardStopMs - distance.nowMs - PROCESS_STOP_GRACE_MS;

  return msBeforeGrace <= 0
    ? null
    : { afterMs: Math.min(msBeforeGrace, maxMs), graceMs: PROCESS_STOP_GRACE_MS };
};

// Of the prover process, which has all the time to the hard stop.
export const getProverTimeout = (distance: HardStopDistance): ChildProcessTimeout | null =>
{
  return getProcessTimeout(distance, Infinity);
};

// The time to pack and save an artifact entry; null for a check too close to its hard stop to start one.
export const getArtifactEntryMs = (distance: HardStopDistance): number | null =>
{
  const msLeft = distance.hardStopMs - distance.nowMs;

  return msLeft < ARTIFACT_ENTRY_MIN_MS ? null : Math.min(msLeft, ARTIFACT_ENTRY_MAX_MS);
};

// null too where an entry has no time any more, since the list would then take its time from the proof for nothing.
export const getCrateListTimeout = (distance: HardStopDistance): ChildProcessTimeout | null =>
{
  return getArtifactEntryMs(distance) === null ? null : getProcessTimeout(distance, CRATE_LIST_MAX_MS);
};
