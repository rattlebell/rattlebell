type ChildProcessEndExited = {
  kind: 'exited';
  exitCode: number;
};

type ChildProcessEndKilled = {
  kind: 'killed';
  signal: string;
};

type ChildProcessEndTimedOut = {
  kind: 'timed-out';
};

// How a child that started ended; the pure core reads it as a type.
export type ChildProcessEnd = ChildProcessEndExited | ChildProcessEndKilled | ChildProcessEndTimedOut;

type ChildProcessOutcomeNotStarted = {
  kind: 'not-started';
  errorCode: string;
};

export type ChildProcessOutcome = ChildProcessEnd | ChildProcessOutcomeNotStarted;

export const runChildProcess = (params: {
  command: string[];
  folderPath: string;
  env: Record<string, string>;
  onLine: (stream: 'stdout' | 'stderr', line: string) => void;
  // null runs the child without a bound.
  timeoutMs: number | null;
}): Promise<ChildProcessOutcome> =>
{
  throw new Error(`runChildProcess is not built yet, so it runs no ${params.command.join(' ')}.`);
};
