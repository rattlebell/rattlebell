export type CheckerLogEvent =
  | 'environment-invalid'
  | 'checker-user-invalid'
  | 'storage-unavailable'
  | 'run-started'
  | 'command-ended'
  | 'command-stderr'
  | 'registry-origin-failed'
  | 'check-answered'
  | 'check-undecided'
  | 'result-saved'
  | 'result-not-saved';

// Never a credential, never a value of the environment but the identifiers of the check, never the body of an answer.
export type CheckerLogFacts = Record<string, string | number | string[]>;

export type CheckerLog = (event: CheckerLogEvent, facts: CheckerLogFacts) => void;

// One JSON object per line; runId is null before the environment that names it parsed.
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

export const createCheckerLog = (params: {
  runId: string | null;
  now: () => number;
  writeLine: (line: string) => void;
}): CheckerLog =>
{
  return (event, facts) =>
  {
    params.writeLine(formatCheckerLogLine({ timeMs: params.now(), runId: params.runId, event: event, facts: facts }));
  };
};
