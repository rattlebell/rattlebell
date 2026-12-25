import { describe, expect, it } from 'vitest';

import type { BellResult } from './errors.ts';

import { bellErrorStatus, collectResults } from './errors.ts';

describe('bellErrorStatus', () =>
{
  it('holds a status for both refusals of an archive of a compiler, which the registry answers', () =>
  {
    expect(bellErrorStatus['toolchain-not-found']).toBe(404);
    expect(bellErrorStatus['toolchain-unavailable']).toBe(503);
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
    expect(collectResults<number>([])).toEqual({ success: true, value: [] });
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
});
