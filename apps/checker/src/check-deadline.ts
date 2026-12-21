import type { ChildProcessTimeout } from '@rattlebell/child-process/child-process';

import { CHECK_BAZEL_STOP_GRACE_SECONDS } from '@rattlebell/contract/limits';

// Kept after the hard stop for the end of the processes of the checker user and the upload of the answer.
const CHECKER_RESERVE_SECONDS = 30;
// What bell check takes after the end of Bazel to read the build events and write its output.
const CHECK_OUTPUT_SECONDS = 10;
// A command gets SIGINT this long before the hard stop and SIGKILL at the hard stop; short, since bell check reads its
// events until right before the hard stop.
const CHECKER_COMMAND_STOP_GRACE_MS = 2000;

export const getPlatformCheckDeadlineMs = (params: {
  startedAtMs: number;
  timeoutSeconds: number;
}): number =>
{
  return params.startedAtMs + params.timeoutSeconds * 1000;
};

// The --timeout of bell check, in whole seconds; null when less than one second is left for the build.
export const getCheckBudgetSeconds = (params: {
  deadlineMs: number;
  nowMs: number;
}): number | null =>
{
  const secondsLeft = (params.deadlineMs - params.nowMs) / 1000;
  const budgetSeconds = Math.floor(
    secondsLeft - CHECKER_RESERVE_SECONDS - CHECK_BAZEL_STOP_GRACE_SECONDS - CHECK_OUTPUT_SECONDS,
  );

  return budgetSeconds < 1 ? null : budgetSeconds;
};

// The timeout of one command of the checker user, whose SIGKILL lands at the hard stop; null once the hard stop leaves
// no grace.
export const getCheckerCommandTimeout = (params: {
  deadlineMs: number;
  nowMs: number;
}): ChildProcessTimeout | null =>
{
  const hardStopMs = params.deadlineMs - CHECKER_RESERVE_SECONDS * 1000;
  const msLeft = hardStopMs - params.nowMs;

  if (msLeft <= CHECKER_COMMAND_STOP_GRACE_MS)
  {
    return null;
  }

  return { afterMs: msLeft - CHECKER_COMMAND_STOP_GRACE_MS, graceMs: CHECKER_COMMAND_STOP_GRACE_MS };
};
