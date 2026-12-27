export type CheckerLogEvent =
  | 'environment-invalid'
  | 'checker-user-invalid'
  | 'storage-unavailable'
  | 'run-started'
  | 'toolchain-not-listed'
  | 'step-ended'
  | 'prover-stderr'
  | 'check-answered'
  | 'check-undecided'
  | 'program-not-saved'
  | 'result-saved'
  | 'result-not-saved'
  | 'toolchain-prepared'
  | 'toolchain-not-prepared';

// Never a credential, never a value of the environment but the identifiers of the check, never the body of an answer.
export type CheckerLogFacts = Record<string, string | number | string[]>;

export type CheckerLog = (event: CheckerLogEvent, facts: CheckerLogFacts) => void;

// One JSON object per line; runId is null outside a check, and before the environment that names it parsed.
export const formatCheckerLogLine = (params: {
  timeMs: number;
  runId: string | null;
  event: CheckerLogEvent;
  facts: CheckerLogFacts;
}): string =>
{
  const entry = {
    time: new Date(params.timeMs).toISOString(),
    runId: params.runId,
    event: params.event,
    ...params.facts,
  };

  return `${JSON.stringify(entry)}\n`;
};
