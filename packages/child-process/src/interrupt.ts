import { AsyncLocalStorage } from 'node:async_hooks';

// Windows has no process groups and no signals: a signal sent there ends its receiver at once.
export const isWindows = process.platform === 'win32';

// The signals that ask bell to stop: Ctrl+C, a request of another process, and a terminal that closes.
export const stopSignals: NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP'];

type SendSignal = (signal: NodeJS.Signals) => void;

// Hands each of the signals this process receives on, in place of its default, until the function it answers is called.
// On Windows it takes them and hands none on, because a console gives Ctrl+C to every process on it.
export const forwardProcessSignals = (signals: NodeJS.Signals[], forwardSignal: SendSignal): () => void =>
{
  const receiveSignal = (signal: NodeJS.Signals): void =>
  {
    if (!isWindows)
    {
      forwardSignal(signal);
    }
  };

  for (const signal of signals)
  {
    process.on(signal, receiveSignal);
  }

  return () =>
  {
    for (const signal of signals)
    {
      process.removeListener(signal, receiveSignal);
    }
  };
};

// Sends SIGINT now, and SIGKILL once the grace passed, unless the function it answers is called before.
export const stopWithGrace = (sendSignal: SendSignal, graceMs: number): () => void =>
{
  sendSignal('SIGINT');

  const killTimer = setTimeout(() =>
  {
    sendSignal('SIGKILL');
  }, graceMs);

  return () =>
  {
    clearTimeout(killTimer);
  };
};

// What can end the work that runs in it before the work is done.
type InterruptScope = {
  // Aborted once the interrupt came.
  signal: AbortSignal;
  // Hands on what a child of the work gets, until the function it answers is called. The signals are those of this
  // process the child takes, for a scope that hands on what the process receives.
  listen: (signals: NodeJS.Signals[], sendSignal: SendSignal) => () => void;
};

const scopes = new AsyncLocalStorage<InterruptScope | null>();

const processScope: InterruptScope = { signal: new AbortController().signal, listen: forwardProcessSignals };

// The scope the caller runs in; outside of each, no interrupt counts as come, and a child gets the signals of this process.
export const getInterruptScope = (): InterruptScope =>
{
  return scopes.getStore() ?? processScope;
};

// Whether the work the caller belongs to was interrupted.
export const isInterrupted = (): boolean =>
{
  return getInterruptScope().signal.aborted;
};

const KILL_GRACE_MS = 5000;

const buildAbortScope = (abortSignal: AbortSignal): InterruptScope =>
{
  return {
    signal: abortSignal,
    listen: (_signals, sendSignal) =>
    {
      let cancelKill: (() => void) | null = null;
      const sendInterrupt = (): void =>
      {
        cancelKill = stopWithGrace(sendSignal, KILL_GRACE_MS);
      };

      abortSignal.addEventListener('abort', sendInterrupt, { once: true });

      return () =>
      {
        abortSignal.removeEventListener('abort', sendInterrupt);
        cancelKill?.();
      };
    },
  };
};

// Runs work the signal interrupts, as Ctrl+C interrupts a command: a child of runChildProcess gets SIGINT, then SIGKILL
// once the grace passed, and no further one starts. One of runForegroundProcess belongs to the terminal and knows no
// scope. The work itself goes on to its end, so the caller awaits its clean-up.
export const runInterruptibly = <TResult>(
  abortSignal: AbortSignal,
  runWork: () => Promise<TResult>,
): Promise<TResult> =>
{
  return scopes.run(buildAbortScope(abortSignal), runWork);
};

// Runs a clean-up of work that may be interrupted already, such as the removal of its container: its children start all
// the same, and get no more than the signals of this process.
export const runShielded = <TResult>(runWork: () => Promise<TResult>): Promise<TResult> =>
{
  return scopes.run(null, runWork);
};

// Calls back at the interrupt of the scope the caller runs in, at once where it came already. Outside a scope it
// listens for the stop signals of this process until the function it answers is called.
const listenForInterrupt = (noteInterrupt: () => void): () => void =>
{
  const outerScope = scopes.getStore() ?? null;

  if (outerScope === null)
  {
    // Not through forwardProcessSignals, which drops each signal on Windows, where Ctrl+C is a SIGINT here too.
    const signals = isWindows ? ['SIGINT'] as const : stopSignals;

    for (const signal of signals)
    {
      process.on(signal, noteInterrupt);
    }

    return () =>
    {
      for (const signal of signals)
      {
        process.removeListener(signal, noteInterrupt);
      }
    };
  }

  if (outerScope.signal.aborted)
  {
    noteInterrupt();
  }

  outerScope.signal.addEventListener('abort', noteInterrupt);

  return () =>
  {
    outerScope.signal.removeEventListener('abort', noteInterrupt);
  };
};

// Aborts the controller at an interrupt while the work runs: the one of the scope the caller runs in, else a stop signal this
// process receives, in place of ending by it. A child that runs then still gets the signal, and none starts after it. For
// work whose requests carry the signal of a controller from before.
export const runAbortingOnInterrupt = async <TResult>(
  interrupt: AbortController,
  runWork: () => Promise<TResult>,
): Promise<TResult> =>
{
  const scope: InterruptScope = { signal: interrupt.signal, listen: getInterruptScope().listen };
  const stopListening = listenForInterrupt(() =>
  {
    interrupt.abort();
  });

  try
  {
    return await scopes.run(scope, runWork);
  }
  finally
  {
    stopListening();
  }
};

// The same for work that asks whether an interrupt came.
export const runNotingInterrupt = <TResult>(
  runWork: (hasInterruptCome: () => boolean) => Promise<TResult>,
): Promise<TResult> =>
{
  const interrupt = new AbortController();

  return runAbortingOnInterrupt(interrupt, () => runWork(() => interrupt.signal.aborted));
};
