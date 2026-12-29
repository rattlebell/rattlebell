import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CallProgress, ProgressMessage } from './call-progress.ts';

import { startCallProgress } from './call-progress.ts';

const startSpecProgress = (sent: ProgressMessage[]): CallProgress =>
{
  return startCallProgress({
    firstActivity: { label: 'Running prove', progress: null },
    sendProgress: (message) =>
    {
      sent.push(message);

      return Promise.resolve();
    },
  });
};

describe('startCallProgress', () =>
{
  beforeEach(() =>
  {
    vi.useFakeTimers();
  });

  afterEach(() =>
  {
    vi.useRealTimers();
  });

  it('repeats what the call does every 10 s, in a count that only grows', () =>
  {
    const sent: ProgressMessage[] = [];
    const progress = startSpecProgress(sent);

    vi.advanceTimersByTime(9999);
    expect(sent).toEqual([]);

    vi.advanceTimersByTime(1);
    progress.report({ label: 'Proving geometry', progress: null });
    vi.advanceTimersByTime(20_000);

    expect(sent).toEqual([
      { progress: 1, message: 'Running prove' },
      { progress: 2, message: 'Proving geometry' },
      { progress: 3, message: 'Proving geometry' },
      { progress: 4, message: 'Proving geometry' },
    ]);
  });

  it('sends the start of a counted activity at once, and its latest count with the next repetition', () =>
  {
    const sent: ProgressMessage[] = [];
    const progress = startSpecProgress(sent);

    for (const done of [0, 1, 2])
    {
      progress.report({ label: 'Downloading', progress: { done: done, total: 9 } });
    }

    expect(sent.map((message) => message.message)).toEqual(['Downloading 0/9']);

    vi.advanceTimersByTime(10_000);

    expect(sent.at(-1)).toEqual({ progress: 2, message: 'Downloading 2/9' });
  });

  it('sends nothing once the call ended', () =>
  {
    const sent: ProgressMessage[] = [];
    const progress = startSpecProgress(sent);

    progress.end();
    progress.report({ label: 'Proving geometry', progress: null });
    vi.advanceTimersByTime(60_000);

    expect(sent).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('starts no timer for a client that asked for no progress', () =>
  {
    const progress = startCallProgress({
      firstActivity: { label: 'Running prove', progress: null },
      sendProgress: null,
    });

    progress.report({ label: 'Proving geometry', progress: null });

    expect(vi.getTimerCount()).toBe(0);
  });

  it('goes on after a message that could not be sent', async () =>
  {
    const sendProgress = vi.fn(() => Promise.reject(new Error('write EPIPE')));
    const progress = startCallProgress({
      firstActivity: { label: 'Running prove', progress: null },
      sendProgress: sendProgress,
    });

    progress.report({ label: 'Proving geometry', progress: null });
    // A rejection nobody handles would end the run of the spec here.
    await vi.advanceTimersByTimeAsync(10_000);

    expect(sendProgress).toHaveBeenCalledTimes(2);
  });

  it('leaves the process free to end', () =>
  {
    vi.useRealTimers();

    const unref = vi.spyOn(Object.getPrototypeOf(setTimeout(() => undefined, 0)) as NodeJS.Timeout, 'unref');

    startSpecProgress([]).end();

    expect(unref).toHaveBeenCalledOnce();
    unref.mockRestore();
  });
});
