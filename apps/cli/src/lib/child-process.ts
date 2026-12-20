import type { Readable } from 'node:stream';

import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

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

// Completes a sentence that names the child, such as "The rattle build of the crate core exited with the code 1".
export const formatChildProcessOutcome = (outcome: ChildProcessOutcome): string =>
{
  switch (outcome.kind)
  {
    case 'exited':
      return `exited with the code ${outcome.exitCode}`;
    case 'killed':
      return `was killed by the signal ${outcome.signal}`;
    case 'timed-out':
      return 'was stopped by its timeout';
    case 'not-started':
      return `could not start: ${outcome.errorCode}`;
  }
};

// Long enough for Bazel to cancel its actions and close its files after SIGINT.
const TIMEOUT_GRACE_MS = 10_000;

// A child runs downloaded code, such as the compiler or the rules of a Rattle tree, so no variable of bell, such as
// RATTLEBELL_TOKEN, reaches it.
export const buildChildProcessEnv = (env: Record<string, string>): Record<string, string> =>
{
  return Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith('RATTLEBELL_')));
};

// Settles once the process and both line readers closed, so no line is reported after the outcome. On the timeout the
// child gets SIGINT, then SIGKILL once the grace passed.
export const runChildProcess = (params: {
  command: string[];
  folderPath: string;
  env: Record<string, string>;
  onLine: (stream: 'stdout' | 'stderr', line: string) => void;
  // null runs the child without a bound.
  timeoutMs: number | null;
  graceMs?: number;
}): Promise<ChildProcessOutcome> =>
{
  const [executablePath, ...childArguments] = params.command;

  if (executablePath === undefined)
  {
    throw new Error('A child process holds no command.');
  }

  return new Promise((resolve) =>
  {
    const child = spawn(executablePath, childArguments, {
      cwd: params.folderPath,
      env: params.env,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let outcome: ChildProcessOutcome | null = null;
    let openReaderCount = 2;
    let timedOut = false;
    let killTimer: NodeJS.Timeout | null = null;

    const timeoutTimer = params.timeoutMs === null
      ? null
      : setTimeout(() =>
      {
        timedOut = true;
        child.kill('SIGINT');
        killTimer = setTimeout(() =>
        {
          child.kill('SIGKILL');
        }, params.graceMs ?? TIMEOUT_GRACE_MS);
      }, params.timeoutMs);

    const clearTimers = (): void =>
    {
      if (timeoutTimer !== null)
      {
        clearTimeout(timeoutTimer);
      }

      if (killTimer !== null)
      {
        clearTimeout(killTimer);
      }
    };

    const settleWhenClosed = (): void =>
    {
      if (outcome !== null && openReaderCount === 0)
      {
        resolve(outcome);
      }
    };

    const reportStreamLines = (stream: Readable, streamName: 'stdout' | 'stderr'): void =>
    {
      const reader = createInterface({ input: stream, crlfDelay: Infinity });

      reader.on('line', (line) =>
      {
        params.onLine(streamName, line);
      });

      reader.on('close', () =>
      {
        openReaderCount -= 1;
        settleWhenClosed();
      });
    };

    reportStreamLines(child.stdout, 'stdout');
    reportStreamLines(child.stderr, 'stderr');

    child.on('error', (error: NodeJS.ErrnoException) =>
    {
      clearTimers();
      outcome ??= { kind: 'not-started', errorCode: error.code ?? error.message };
      settleWhenClosed();
    });

    child.on('close', (exitCode, signal) =>
    {
      clearTimers();

      if (timedOut)
      {
        outcome ??= { kind: 'timed-out' };
      }
      else if (exitCode !== null)
      {
        outcome ??= { kind: 'exited', exitCode: exitCode };
      }
      else if (signal !== null)
      {
        outcome ??= { kind: 'killed', signal: signal };
      }
      else
      {
        throw new Error('The child process closed with neither an exit code nor a signal.');
      }

      settleWhenClosed();
    });
  });
};
