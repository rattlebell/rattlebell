import { describe, expect, it } from 'vitest';

import { runAbortingOnInterrupt, runNotingInterrupt } from './interrupt.ts';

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
});

describe('runNotingInterrupt', () =>
{
  it('tells the work of a SIGINT from the moment it came', async () =>
  {
    const answers = await runNotingInterrupt((isInterrupted) =>
    {
      const before = isInterrupted();

      process.emit('SIGINT', 'SIGINT');

      return Promise.resolve([before, isInterrupted()]);
    });

    expect(answers).toEqual([false, true]);
  });

  it('stops listening once the work ended, also where it failed', async () =>
  {
    const listenerCount = process.listenerCount('SIGINT');

    await runNotingInterrupt(() => Promise.resolve());
    await expect(runNotingInterrupt(() => Promise.reject(new Error('no work')))).rejects.toThrow('no work');

    expect(process.listenerCount('SIGINT')).toBe(listenerCount);
  });
});
