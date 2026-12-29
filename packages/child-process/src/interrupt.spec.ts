import { describe, expect, it, onTestFinished, vi } from 'vitest';

import type { ChildProcessOutcome } from './child-process.ts';

import { runChildProcess } from './child-process.ts';
import {
  isInterrupted,
  runAbortingOnInterrupt,
  runInterruptibly,
  runNotingInterrupt,
  runShielded,
} from './interrupt.ts';
import { createTemporaryFolder } from './temporary-folder.fixtures.ts';

const runSpecScript = async (script: string, onLine: (line: string) => void): Promise<ChildProcessOutcome> =>
{
  return runChildProcess({
    command: ['/bin/sh', '-c', script],
    folderPath: await createTemporaryFolder(),
    env: { PATH: process.env['PATH'] ?? '/usr/bin:/bin' },
    onLine: (_stream, line) =>
    {
      onLine(line);
    },
    timeout: null,
  });
};

const startNothing = (): never =>
{
  throw new Error('A child started after the interrupt.');
};

describe('runAbortingOnInterrupt', () =>
{
  it('aborts at a SIGINT while the work runs, and at none after it', async () =>
  {
    const interrupt = new AbortController();
    const laterInterrupt = new AbortController();

    const answers = await runAbortingOnInterrupt(interrupt, () =>
    {
      const before = interrupt.signal.aborted;

      process.emit('SIGINT', 'SIGINT');

      return Promise.resolve([before, interrupt.signal.aborted]);
    });

    await runAbortingOnInterrupt(laterInterrupt, () => Promise.resolve());
    process.emit('SIGINT', 'SIGINT');

    expect(answers).toEqual([false, true]);
    expect(laterInterrupt.signal.aborted).toBe(false);
  });

  it('aborts at the interrupt of the scope around it, also where that came before', async () =>
  {
    const abortController = new AbortController();
    const interrupt = new AbortController();
    const laterInterrupt = new AbortController();

    const answers = await runInterruptibly(abortController.signal, async () =>
    {
      const early = await runAbortingOnInterrupt(interrupt, () =>
      {
        const before = interrupt.signal.aborted;

        abortController.abort();

        return Promise.resolve([before, interrupt.signal.aborted, isInterrupted()]);
      });
      const late = await runAbortingOnInterrupt(laterInterrupt, () => Promise.resolve(isInterrupted()));

      return [...early, late];
    });

    expect(answers).toEqual([false, true, true, true]);
  });
});

describe('runNotingInterrupt', () =>
{
  it.each(process.platform === 'win32' ? ['SIGINT'] as const : ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)(
    'tells the work of a %s from the moment it came',
    async (signal) =>
    {
      const listeners = process.listenerCount(signal);
      const answers = await runNotingInterrupt((hasInterruptCome) =>
      {
        const before = [hasInterruptCome(), isInterrupted()];

        process.emit(signal, signal);

        return Promise.resolve([...before, hasInterruptCome(), isInterrupted()]);
      });

      expect(answers).toEqual([false, false, true, true]);
      expect(isInterrupted()).toBe(false);
      expect(process.listenerCount(signal)).toBe(listeners);
    },
  );

  it('stops listening once the work ended, also where it failed', async () =>
  {
    const listenerCount = process.listenerCount('SIGINT');

    await runNotingInterrupt(() => Promise.resolve());
    await expect(runNotingInterrupt(() => Promise.reject(new Error('no work')))).rejects.toThrow('no work');

    expect(process.listenerCount('SIGINT')).toBe(listenerCount);
  });

  it('tells the work of the interrupt of the scope around it, and listens to no signal of its own', async () =>
  {
    const abortController = new AbortController();
    const listenerCount = process.listenerCount('SIGINT');

    const answers = await runInterruptibly(abortController.signal, () =>
    {
      return runNotingInterrupt((hasInterruptCome) =>
      {
        const before = hasInterruptCome();
        const addedListenerCount = process.listenerCount('SIGINT') - listenerCount;

        abortController.abort();

        return Promise.resolve([before, addedListenerCount, hasInterruptCome()]);
      });
    });

    expect(answers).toEqual([false, 0, true]);
  });
});

describe.skipIf(process.platform === 'win32')('a child in the scope of an interrupt', () =>
{
  it('gets the SIGINT of the abort, as it gets the one of Ctrl+C', async () =>
  {
    const abortController = new AbortController();
    const lines: string[] = [];

    const outcome = await runInterruptibly(abortController.signal, () =>
    {
      return runSpecScript(
        "trap 'kill $pid; echo interrupted; exit 7' INT; sleep 30 > /dev/null & pid=$!; echo started; wait $pid",
        (line) =>
        {
          lines.push(line);
          abortController.abort();
        },
      );
    });

    expect(outcome).toEqual({ kind: 'exited', exitCode: 7 });
    expect(lines).toEqual(['started', 'interrupted']);
  });

  it('gets a SIGKILL 5 seconds after the abort where it ignores the SIGINT', async () =>
  {
    const abortController = new AbortController();

    vi.useFakeTimers({ toFake: ['setTimeout'] });
    onTestFinished(() =>
    {
      vi.useRealTimers();
    });

    const outcome = await runInterruptibly(abortController.signal, () =>
    {
      return runSpecScript('trap "" INT; echo started; exec sleep 30', () =>
      {
        abortController.abort();
        vi.advanceTimersByTime(5000);
      });
    });

    expect(outcome).toEqual({ kind: 'killed', signal: 'SIGKILL' });
  });

  it('never starts after the abort, and no SIGINT of the process counts', async () =>
  {
    const abortController = new AbortController();

    const outcomes = await runInterruptibly(abortController.signal, async () =>
    {
      const before = await runSpecScript('exit 3', startNothing);

      abortController.abort();

      return [before, await runSpecScript('echo started', startNothing)];
    });

    expect(outcomes).toEqual([{ kind: 'exited', exitCode: 3 }, { kind: 'killed', signal: 'SIGINT' }]);
  });

  it('never starts after a SIGINT of the process that was noted', async () =>
  {
    const outcome = await runNotingInterrupt(() =>
    {
      process.emit('SIGINT', 'SIGINT');

      return runSpecScript('echo started', startNothing);
    });

    expect(outcome).toEqual({ kind: 'killed', signal: 'SIGINT' });
  });

  it('starts after the abort for a clean-up, which the abort does not end', async () =>
  {
    const abortController = new AbortController();
    const lines: string[] = [];

    const outcome = await runInterruptibly(abortController.signal, () =>
    {
      return runShielded(() =>
      {
        abortController.abort();

        return runSpecScript('echo cleaned', (line) =>
        {
          lines.push(line);
        });
      });
    });

    expect(outcome).toEqual({ kind: 'exited', exitCode: 0 });
    expect(lines).toEqual(['cleaned']);
  });
});
