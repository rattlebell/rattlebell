import type { Readable, Writable } from 'node:stream';

import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { Transform } from 'node:stream';

import { forwardProcessSignals, getInterruptScope, isWindows, stopWithGrace } from './interrupt.ts';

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
  // Null when a signal ended the child; a child may also exit by itself within the grace.
  exitCode: number | null;
};

// How a child that started ended; the pure core reads it as a type.
export type ChildProcessEnd = ChildProcessEndExited | ChildProcessEndKilled | ChildProcessEndTimedOut;

type ChildProcessOutcomeNotStarted = {
  kind: 'not-started';
  errorCode: string;
};

export type ChildProcessOutcome = ChildProcessEnd | ChildProcessOutcomeNotStarted;

export const hasSucceeded = (outcome: ChildProcessOutcome): boolean =>
{
  return outcome.kind === 'exited' && outcome.exitCode === 0;
};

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

export type ChildProcessLineReporter = (stream: 'stdout' | 'stderr', line: string) => void;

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

type ChildStart<TChild> = { success: true; child: TChild; } | { success: false; errorCode: string; };

// node hands some errors of a start, such as ENOENT, to the event error of the child, and throws every other one, such
// as ENOEXEC for a file the system cannot start.
export const attemptChildStart = <TChild>(startChild: () => TChild): ChildStart<TChild> =>
{
  try
  {
    return { success: true, child: startChild() };
  }
  catch (e)
  {
    if (e instanceof Error && 'syscall' in e && 'code' in e && typeof e.code === 'string')
    {
      return { success: false, errorCode: e.code };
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

// How long after the child exits the run waits for its output pipes to end before it settles regardless. The child
// leads a process group the timeout signals, but a process that left that group, such as a build daemon that put
// itself in a session of its own, inherits the pipes and no signal of the run reaches it; without this bound the run
// would wait for that process, and the hard stop would not hold. Such a process outlives the run; the checker ends every
// process of its user afterwards.
const SETTLE_AFTER_EXIT_MS = 1000;

// For a child that may write without an end, or a line without one, which would fill the memory of this process.
type OutputBound = {
  maxBytes: Record<'stdout' | 'stderr', number>;
  // Called once for a stream that passes the bound.
  onExceeded: (stream: 'stdout' | 'stderr') => void;
};

// Hands on the bytes up to the bound and reads the others to drop them, so the child never waits for its pipe.
const createBoundedStream = (maxBytes: number, onExceeded: () => void): Transform =>
{
  let readBytes = 0;

  return new Transform({
    transform: (chunk: Buffer, _encoding, callback) =>
    {
      const roomBytes = Math.max(0, maxBytes - readBytes);
      const wasWithinBound = readBytes <= maxBytes;

      readBytes += chunk.byteLength;

      if (wasWithinBound && readBytes > maxBytes)
      {
        onExceeded();
      }

      callback(null, chunk.subarray(0, roomBytes));
    },
  });
};

type RunChildProcessParams = {
  command: string[];
  folderPath: string;
  env: Record<string, string>;
  onLine: ChildProcessLineReporter;
  // Left out, each line is reported whole, however long.
  outputBound?: OutputBound;
  // null runs the child without a bound.
  timeout: ChildProcessTimeout | null;
  // The signals this process passes on to the group of the child in place of ending by them; left out, SIGINT alone.
  forwardedSignals?: NodeJS.Signals[];
  // Those it passes on to the child alone, and not to what the child started; left out, none.
  childOnlySignals?: NodeJS.Signals[];
};

// Settles once the process exited and either both line readers closed or SETTLE_AFTER_EXIT_MS passed, so no line is
// reported after the outcome and a process that left the group cannot hold the run open. Except on Windows, the child
// leads a process group of its own, so each signal but those for the child alone reaches the processes it started and
// kept in the group: every forwarded signal bell receives while the child runs, and on the timeout SIGINT, then SIGKILL
// once the grace passed or the run settles with its output still open. In a scope of interrupt.ts the interrupt of the
// scope takes the place of the forwarded signals; one that came already starts no child and answers it as killed.
const runReportingOutput = (
  params: RunChildProcessParams & {
    // Only the caller with text to send gets a pipe for stdin.
    onInput?: (pipe: Writable) => void;
    // Gets the bytes of stdout as they come, which may break within a character.
    onOutputChunk?: (chunk: Buffer) => void;
  },
): Promise<ChildProcessOutcome> =>
{
  const [executablePath, ...childArguments] = params.command;

  if (executablePath === undefined)
  {
    throw new Error('A child process holds no command.');
  }

  const spawnOptions = {
    cwd: params.folderPath,
    env: params.env,
    shell: false,
    // On Windows a detached child loses the console, and with it the Ctrl+C.
    detached: !isWindows,
  };
  const interruptScope = getInterruptScope();

  return new Promise((resolve) =>
  {
    if (interruptScope.signal.aborted)
    {
      resolve({ kind: 'killed', signal: 'SIGINT' });

      return;
    }

    const start = attemptChildStart(() =>
      params.onInput === undefined
        ? spawn(executablePath, childArguments, { ...spawnOptions, stdio: ['ignore', 'pipe', 'pipe'] })
        : spawn(executablePath, childArguments, { ...spawnOptions, stdio: ['pipe', 'pipe', 'pipe'] })
    );

    if (!start.success)
    {
      resolve({ kind: 'not-started', errorCode: start.errorCode });

      return;
    }

    const child = start.child;

    let openReaderCount = 2;
    let timedOut = false;
    let cancelKill: (() => void) | null = null;
    let settleTimer: NodeJS.Timeout | null = null;
    let settled = false;
    let exitOutcome: ChildProcessOutcome | null = null;

    const readers: ReturnType<typeof createInterface>[] = [];

    const signalChildGroup = (signal: NodeJS.Signals): void =>
    {
      if (isWindows)
      {
        // Whatever the signal, it ends the child at once, and nothing the child started.
        child.kill(signal);
      }
      else if (child.pid !== undefined)
      {
        signalProcessGroup(child.pid, signal);
      }
    };

    // The group of the child no longer gets the SIGINT of the terminal.
    const stopForwardingToGroup = interruptScope.listen(params.forwardedSignals ?? ['SIGINT'], signalChildGroup);
    const stopForwardingToChild = forwardProcessSignals(params.childOnlySignals ?? [], (signal) =>
    {
      child.kill(signal);
    });

    const timeout = params.timeout;
    const timeoutTimer = timeout === null
      ? null
      : setTimeout(() =>
      {
        timedOut = true;
        cancelKill = stopWithGrace(signalChildGroup, timeout.graceMs);
      }, timeout.afterMs);

    const stopWatchingChild = (): void =>
    {
      stopForwardingToGroup();
      stopForwardingToChild();

      if (timeoutTimer !== null)
      {
        clearTimeout(timeoutTimer);
      }
    };

    // Reports no line after it, so a process that still holds a pipe writes nowhere the outcome reader can see.
    const settle = (outcome: ChildProcessOutcome): void =>
    {
      if (settled)
      {
        return;
      }

      settled = true;

      if (settleTimer !== null)
      {
        clearTimeout(settleTimer);
      }

      cancelKill?.();

      for (const reader of readers)
      {
        reader.close();
      }

      child.stdin?.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
      resolve(outcome);
    };

    // The child exited, so its outcome stands; it settles once the pipes end, or once the bound passes for a process
    // that holds them open. After a timeout or an interrupt such a process may be one of the group that ignored the
    // SIGINT, and the bound may pass before the grace does, so it gets its SIGKILL here.
    const settleAfterExit = (outcome: ChildProcessOutcome): void =>
    {
      if (settled)
      {
        return;
      }

      stopWatchingChild();
      exitOutcome = outcome;

      if (openReaderCount === 0)
      {
        settle(outcome);

        return;
      }

      settleTimer = setTimeout(() =>
      {
        if (timedOut || interruptScope.signal.aborted)
        {
          signalChildGroup('SIGKILL');
        }

        settle(outcome);
      }, SETTLE_AFTER_EXIT_MS);
    };

    const reportStreamLines = (stream: Readable, streamName: 'stdout' | 'stderr'): void =>
    {
      const bound = params.outputBound;
      const input = bound === undefined
        ? stream
        : stream.pipe(createBoundedStream(bound.maxBytes[streamName], () =>
        {
          bound.onExceeded(streamName);
        }));
      const reader = createInterface({ input: input, crlfDelay: Infinity });

      readers.push(reader);

      reader.on('line', (line) =>
      {
        if (!settled)
        {
          params.onLine(streamName, line);
        }
      });

      reader.on('close', () =>
      {
        openReaderCount -= 1;

        if (openReaderCount === 0 && exitOutcome !== null)
        {
          settle(exitOutcome);
        }
      });
    };

    reportStreamLines(child.stdout, 'stdout');
    reportStreamLines(child.stderr, 'stderr');

    child.once('spawn', () =>
    {
      if (child.stdin !== null)
      {
        params.onInput?.(child.stdin);
      }
    });

    child.stdout.on('data', (chunk: Buffer) =>
    {
      if (!settled)
      {
        params.onOutputChunk?.(chunk);
      }
    });

    child.on('error', (error: NodeJS.ErrnoException) =>
    {
      // An error of a child that runs, such as a signal it may not get, is not its end.
      if (child.pid === undefined)
      {
        stopWatchingChild();
        settle({ kind: 'not-started', errorCode: error.code ?? error.message });
      }
    });

    // The exit of the child, not the end of its pipes, is the outcome: a process that left the group may hold the pipes
    // open after the child itself ended.
    child.on('exit', (exitCode, signal) =>
    {
      if (settled)
      {
        return;
      }

      if (timedOut)
      {
        settleAfterExit({ kind: 'timed-out', exitCode: exitCode });
      }
      else if (exitCode !== null)
      {
        settleAfterExit({ kind: 'exited', exitCode: exitCode });
      }
      else if (signal !== null)
      {
        settleAfterExit({ kind: 'killed', signal: signal });
      }
      else
      {
        throw new Error('The child process exited with neither an exit code nor a signal.');
      }
    });
  });
};

export const runChildProcess = (params: RunChildProcessParams): Promise<ChildProcessOutcome> =>
{
  return runReportingOutput(params);
};

export type GatheredChildProcess = {
  outcome: ChildProcessOutcome;
  // Only for a call with inputText. Whether all its bytes went to the pipe, not how many the child read.
  inputWritten?: boolean;
  // What the program wrote on stdout, unchanged.
  outputText: string;
  // Of stdout; the version of Node.js decides whether U+2028 and U+2029 end a line too.
  outputLines: string[];
  // Of stderr.
  errorLines: string[];
};

// For a program whose output fits into memory.
export const gatherChildProcess = async (
  params: Omit<RunChildProcessParams, 'onLine'> & { inputText?: string; },
): Promise<GatheredChildProcess> =>
{
  const outputChunks: Buffer[] = [];
  const lines: Record<'stdout' | 'stderr', string[]> = { stdout: [], stderr: [] };
  const { inputText, ...run } = params;
  let inputWritten = false;

  const writeInput = (pipe: Writable): void =>
  {
    pipe.on('error', () =>
    {
      // A child can refuse a call before it reads the input. Keep its outcome and report the incomplete write.
      inputWritten = false;
    });
    pipe.once('finish', () =>
    {
      inputWritten = true;
    });
    pipe.end(inputText);
  };

  const outcome = await runReportingOutput({
    ...run,
    ...(inputText === undefined ? {} : { onInput: writeInput }),
    onLine: (stream, line) =>
    {
      lines[stream].push(line);
    },
    onOutputChunk: (chunk) =>
    {
      outputChunks.push(chunk);
    },
  });

  return {
    outcome: outcome,
    ...(inputText === undefined ? {} : { inputWritten: inputWritten }),
    outputText: Buffer.concat(outputChunks).toString('utf8'),
    outputLines: lines.stdout,
    errorLines: lines.stderr,
  };
};
