// Every event of the log, with the facts that of a private check keeps of it, null for an event it leaves out: no name,
// no line of source, and no reason that could quote one. docs/platform-checker.md lists what such a check then records
// nowhere.
const privateCheckFactNames = {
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
  // The word of the confined process, which nothing of the runner compared, so its line says no more than that.
  'built-crate-mismatch-reported': [],
  'proof-discarded': [],
  'check-answered': ['state'],
  'check-undecided': null,
  'program-not-saved': null,
  'artifact-entry-not-saved': [],
  'result-saved': ['state'],
  'result-not-saved': ['reason'],
  'toolchain-prepared': null,
  'toolchain-not-prepared': null,
} satisfies Record<string, string[] | null>;

export type CheckerLogEvent = keyof typeof privateCheckFactNames;

// Never a credential or a signed address, never a value of the environment but the identifiers of the check, and never
// the body of an answer but that of a discarded proof, which stands nowhere else.
export type CheckerLogFacts = Record<string, string | number | string[]>;

export type CheckerLog = (event: CheckerLogEvent, facts: CheckerLogFacts) => void;

export const createPrivateCheckLog = (log: CheckerLog): CheckerLog =>
{
  return (event, facts) =>
  {
    const factNames: string[] | null = privateCheckFactNames[event];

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
