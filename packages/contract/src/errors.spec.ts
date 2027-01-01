import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import type { BellResult, Result } from './errors.ts';

import {
  bellErrorStatus,
  collectEachResult,
  collectEachResultConcurrently,
  collectResults,
  formatInvalidFields,
} from './errors.ts';

describe('bellErrorStatus', () =>
{
  it('holds a status for both refusals of an archive of a compiler, which the registry answers', () =>
  {
    expect(bellErrorStatus['toolchain-not-found']).toBe(404);
    expect(bellErrorStatus['toolchain-unavailable']).toBe(503);
  });
});

describe('formatInvalidFields', () =>
{
  const formatFaults = (entryCount: number): string =>
  {
    const parsed = z.array(z.string('no text')).safeParse(Array.from({ length: entryCount }, () => 0));

    return parsed.success ? '' : formatInvalidFields(parsed.error.issues);
  };

  it('names each field up to the bound, and past it only how many more there are', () =>
  {
    expect(formatFaults(2)).toBe('0: no text; 1: no text');
    expect(formatFaults(20)).toMatch(/; 19: no text$/u);
    expect(formatFaults(5000)).toMatch(/; 19: no text; and 4980 more$/u);
  });
});

const succeed = (value: number): BellResult<number> =>
{
  return { success: true, value: value };
};

const fail = (message: string): BellResult<number> =>
{
  return { success: false, error: { code: 'invalid-request', message: message, fix: 'Run the command again.' } };
};

describe('collectResults', () =>
{
  it('collects every value in the order of the results', () =>
  {
    expect(collectResults([succeed(1), succeed(3), succeed(2)])).toEqual({ success: true, value: [1, 3, 2] });
  });

  it('collects no values into an empty list', () =>
  {
    expect(collectResults([])).toEqual({ success: true, value: [] });
  });

  it('answers the first failure in the order of the results, and no value', () =>
  {
    const firstFailure = fail('first');

    expect(collectResults([succeed(1), firstFailure, fail('second')])).toEqual(firstFailure);
  });

  it('answers a failure that comes first, even when a later result succeeds', () =>
  {
    const firstFailure = fail('first');

    expect(collectResults([firstFailure, succeed(2), fail('second')])).toEqual(firstFailure);
  });

  it('answers a failure whose error is a text', () =>
  {
    const results: Result<number, string>[] = [{ success: true, value: 1 }, { success: false, error: 'first' }];

    expect(collectResults(results)).toEqual({ success: false, error: 'first' });
  });
});

type SpecPool = {
  collected: Promise<BellResult<number[]>>;
  // The items that started, in their order.
  startedItems: number[];
  hasAnswered: () => boolean;
  // Ends one item that runs, and lets what follows from it run.
  endItem: (item: number, result: BellResult<number>) => Promise<void>;
};

// Runs the items, each of which stays open until the spec ends it.
const startPool = (items: number[], concurrency: number): SpecPool =>
{
  const openItems = new Map<number, PromiseWithResolvers<BellResult<number>>>();
  const startedItems: number[] = [];
  const answer = { hasArrived: false };
  const collected = collectEachResultConcurrently({
    items: items,
    concurrency: concurrency,
    loadResult: (item) =>
    {
      const opened = Promise.withResolvers<BellResult<number>>();
      openItems.set(item, opened);
      startedItems.push(item);

      return opened.promise;
    },
  }).finally(() =>
  {
    answer.hasArrived = true;
  });

  return {
    collected: collected,
    startedItems: startedItems,
    hasAnswered: () => answer.hasArrived,
    endItem: async (item, result) =>
    {
      openItems.get(item)?.resolve(result);
      await vi.advanceTimersByTimeAsync(0);
    },
  };
};

describe('collectEachResultConcurrently', () =>
{
  beforeEach(() =>
  {
    vi.useFakeTimers();
  });

  afterEach(() =>
  {
    vi.useRealTimers();
  });

  it('collects the values in the order of the items, though they end in another order', async () =>
  {
    const pool = startPool([1, 2, 3], 3);

    await pool.endItem(3, succeed(30));
    await pool.endItem(1, succeed(10));
    await pool.endItem(2, succeed(20));

    expect(await pool.collected).toEqual({ success: true, value: [10, 20, 30] });
  });

  it('runs as many items at once as it may, and starts the next one once any of them ended', async () =>
  {
    const pool = startPool([1, 2, 3, 4], 2);

    expect(pool.startedItems).toEqual([1, 2]);

    await pool.endItem(2, succeed(20));

    expect(pool.startedItems).toEqual([1, 2, 3]);

    await pool.endItem(3, succeed(30));

    expect(pool.startedItems).toEqual([1, 2, 3, 4]);

    await pool.endItem(1, succeed(10));
    await pool.endItem(4, succeed(40));

    expect(await pool.collected).toEqual({ success: true, value: [10, 20, 30, 40] });
  });

  it('starts nothing after a failure, and answers once the running items ended', async () =>
  {
    const pool = startPool([1, 2, 3, 4, 5], 3);

    await pool.endItem(2, fail('second'));

    expect(pool.hasAnswered()).toBe(false);

    await pool.endItem(1, succeed(10));

    expect(pool.hasAnswered()).toBe(false);

    await pool.endItem(3, succeed(30));

    expect(await pool.collected).toEqual(fail('second'));
    expect(pool.startedItems).toEqual([1, 2, 3]);
  });

  it('answers the first failure to arrive, not the first in the order of the items', async () =>
  {
    const pool = startPool([1, 2], 2);

    await pool.endItem(2, fail('second'));
    await pool.endItem(1, fail('first'));

    expect(await pool.collected).toEqual(fail('second'));
  });

  it('collects no items into an empty list', async () =>
  {
    const pool = startPool([], 3);

    expect(await pool.collected).toEqual({ success: true, value: [] });
    expect(pool.startedItems).toEqual([]);
  });

  it('starts each item once where it may run more than there are', async () =>
  {
    const pool = startPool([1, 2], 8);

    expect(pool.startedItems).toEqual([1, 2]);

    await pool.endItem(1, succeed(10));
    await pool.endItem(2, succeed(20));

    expect(await pool.collected).toEqual({ success: true, value: [10, 20] });
    expect(pool.startedItems).toEqual([1, 2]);
  });
});

describe('collectEachResult', () =>
{
  it('collects every value in the order of the items, and starts each once the one before it ended', async () =>
  {
    const steps: string[] = [];

    const collected = await collectEachResult([1, 3, 2], async (item) =>
    {
      steps.push(`start ${item}`);
      await Promise.resolve();
      steps.push(`end ${item}`);

      return succeed(item * 10);
    });

    expect(collected).toEqual({ success: true, value: [10, 30, 20] });
    expect(steps).toEqual(['start 1', 'end 1', 'start 3', 'end 3', 'start 2', 'end 2']);
  });

  it('answers the first failure, and starts nothing after it', async () =>
  {
    const startedItems: string[] = [];

    const collected = await collectEachResult(['good', 'first', 'second'], (item) =>
    {
      startedItems.push(item);

      return Promise.resolve(item === 'good' ? succeed(1) : fail(item));
    });

    expect(collected).toEqual(fail('first'));
    expect(startedItems).toEqual(['good', 'first']);
  });

  it('collects no items into an empty list', async () =>
  {
    expect(await collectEachResult([], () => Promise.resolve(fail('never')))).toEqual({ success: true, value: [] });
  });
});
