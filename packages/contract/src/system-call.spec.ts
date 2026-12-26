import { describe, expect, it } from 'vitest';

import { attemptSystemCall } from './system-call.ts';

describe('attemptSystemCall', () =>
{
  it('answers the value of a call that succeeds', async () =>
  {
    expect(await attemptSystemCall(() => Promise.resolve('content'))).toEqual({ success: true, value: 'content' });
  });

  it('answers an error with a system code as it was thrown', async () =>
  {
    const error = Object.assign(new Error('no such file'), { code: 'ENOENT' });
    const outcome = await attemptSystemCall(() => Promise.reject(error));

    expect(outcome.success ? null : outcome.error).toBe(error);
  });

  it.each([
    { title: 'without a code', error: new Error('a bug') },
    { title: 'whose code is no text', error: Object.assign(new Error('a bug'), { code: 7 }) },
  ])('throws an error $title', async (thrown) =>
  {
    await expect(attemptSystemCall(() => Promise.reject(thrown.error))).rejects.toBe(thrown.error);
  });
});
