import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import type { BellResult, Result } from './errors.ts';

import { bellErrorStatus, collectEachResult, collectResults, formatInvalidFields } from './errors.ts';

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
