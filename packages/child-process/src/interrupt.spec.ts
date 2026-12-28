import { describe, expect, it } from 'vitest';

import { runNotingInterrupt } from './interrupt.ts';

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
