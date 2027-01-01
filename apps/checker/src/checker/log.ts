export type CheckerLogEvent =
  | 'environment-invalid'
  | 'checker-user-invalid'
  | 'storage-unavailable'
  | 'run-started'
  | 'toolchain-not-listed'
  | 'step-ended'
  | 'crate-list-stderr'
  | 'prover-stderr'
  | 'entry-left-out'
  | 'entry-hash-mismatch'
  | 'entries-taken'
  | 'proof-discarded'
  | 'check-answered'
  | 'check-undecided'
  | 'program-not-saved'
  | 'artifact-entry-not-saved'
  | 'result-saved'
  | 'result-not-saved'
  | 'toolchain-prepared'
  | 'toolchain-not-prepared';

// Never a credential or a signed address, never a value of the environment but the identifiers of the check, and never
// the body of an answer but that of a discarded proof, which stands nowhere else.
export type CheckerLogFacts = Record<string, string | number | string[]>;

export type CheckerLog = (event: CheckerLogEvent, facts: CheckerLogFacts) => void;

// The facts the log of a private check keeps of each event, null for an event it leaves out: no name, no line of source,
// and no reason that could quote one. docs/platform-checker.md lists what such a check then records nowhere.
const privateCheckFactNames: Record<CheckerLogEvent, string[] | null> = {
  'environment-invalid': ['variableNames'],
  'checker-user-invalid': ['userName', 'reason'],
  'storage-unavailable': ['failure', 'reason'],
  'run-started': [],
  'toolchain-not-listed': ['reason'],
  'step-ended': ['step', 'durationMs'],
  'crate-list-stderr': null,
  'prover-stderr': null,
  'entry-left-out': [],
  'entry-hash-mismatch': [],
  'entries-taken': ['count'],
  'proof-discarded': [],
  'check-answered': ['state'],
  'check-undecided': null,
  'program-not-saved': null,
  'artifact-entry-not-saved': [],
  'result-saved': ['state'],
  'result-not-saved': ['reason'],
  'toolchain-prepared': null,
  'toolchain-not-prepared': null,
};

export const createPrivateCheckLog = (log: CheckerLog): CheckerLog =>
{
  return (event, facts) =>
  {
    const factNames = privateCheckFactNames[event];

    if (factNames === null)
    {
      return;
    }

    log(event, Object.fromEntries(Object.entries(facts).filter(([name]) => factNames.includes(name))));
  };
};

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
