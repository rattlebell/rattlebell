import type { SpawnOptionsWithStdioTuple, StdioNull, StdioPipe } from 'node:child_process';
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

// A timer of node holds at most 2^31 - 1 ms and fires at once for a longer delay, so no timeout may be longer.
export const CHILD_PROCESS_TIMEOUT_MAX_MS = 2 ** 31 - 1;

export const CHILD_PROCESS_TIMEOUT_MAX_SECONDS = Math.floor(CHILD_PROCESS_TIMEOUT_MAX_MS / 1000);

const TIMEOUT_SECONDS_PATTERN = /^[1-9]\d*$/u;

// A whole number of seconds from 1 to CHILD_PROCESS_TIMEOUT_MAX_SECONDS, written without a sign or a leading zero;
// null for any other text.
export const parseTimeoutSeconds = (text: string): number | null =>
{
  if (!TIMEOUT_SECONDS_PATTERN.test(text))
  {
    return null;
  }

  const seconds = Number(text);

  return seconds > CHILD_PROCESS_TIMEOUT_MAX_SECONDS ? null : seconds;
};

export type ChildProcessTimeout = {
  afterMs: number;
  // How long the child has after SIGINT before SIGKILL.
  graceMs: number;
};

export type ChildProcessUser = {
  uid: number;
  gid: number;
};

const isNoSuchProcessError = (error: unknown): boolean =>
{
  return error instanceof Error && 'code' in error && error.code === 'ESRCH';
};

const signalProcessGroup = (groupId: number, signal: NodeJS.Signals): void =>
{
  try
  {
    process.kill(-groupId, signal);
  }
  catch (e)
  {
    // The last process of the group ended before the child closed.
    if (isNoSuchProcessError(e))
    {
      return;
    }

    throw e;
  }
};

// A child runs downloaded code, such as the compiler or the rules of a Rattle tree, so no variable of bell, such as
// RATTLEBELL_TOKEN, reaches it.
export const buildChildProcessEnv = (env: Record<string, string>): Record<string, string> =>
{
  return Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith('RATTLEBELL_')));
};

// Settles once the process and both line readers closed, so no line is reported after the outcome. The child leads a
// process group of its own, so each signal reaches the processes it started too: every SIGINT bell receives while the
// child runs, and on the timeout SIGINT, then SIGKILL once the grace passed.
export const runChildProcess = (params: {
  command: string[];
  folderPath: string;
  env: Record<string, string>;
  onLine: (stream: 'stdout' | 'stderr', line: string) => void;
  // null runs the child without a bound.
  timeout: ChildProcessTimeout | null;
  // The user the child runs as; left out, it runs as the user of this process.
  user?: ChildProcessUser;
}): Promise<ChildProcessOutcome> =>
{
  const [executablePath, ...childArguments] = params.command;

  if (executablePath === undefined)
  {
    throw new Error('A child process holds no command.');
  }

  const spawnOptions: SpawnOptionsWithStdioTuple<StdioNull, StdioPipe, StdioPipe> = {
    cwd: params.folderPath,
    env: params.env,
    shell: false,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  };

  if (params.user !== undefined)
  {
    spawnOptions.uid = params.user.uid;
    spawnOptions.gid = params.user.gid;
  }

  return new Promise((resolve) =>
  {
    const child = spawn(executablePath, childArguments, spawnOptions);

    let outcome: ChildProcessOutcome | null = null;
    let openReaderCount = 2;
    let timedOut = false;
    let killTimer: NodeJS.Timeout | null = null;

    const signalChildGroup = (signal: NodeJS.Signals): void =>
    {
      if (child.pid !== undefined)
      {
        signalProcessGroup(child.pid, signal);
      }
    };

    // The group of the child no longer gets the SIGINT of the terminal.
    const forwardInterrupt = (): void =>
    {
      signalChildGroup('SIGINT');
    };

    process.on('SIGINT', forwardInterrupt);

    const timeout = params.timeout;
    const timeoutTimer = timeout === null
      ? null
      : setTimeout(() =>
      {
        timedOut = true;
        signalChildGroup('SIGINT');
        killTimer = setTimeout(() =>
        {
          signalChildGroup('SIGKILL');
        }, timeout.graceMs);
      }, timeout.afterMs);

    const stopWatchingChild = (): void =>
    {
      process.removeListener('SIGINT', forwardInterrupt);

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
      stopWatchingChild();
      outcome ??= { kind: 'not-started', errorCode: error.code ?? error.message };
      settleWhenClosed();
    });

    child.on('close', (exitCode, signal) =>
    {
      stopWatchingChild();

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
