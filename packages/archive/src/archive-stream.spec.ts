import { buffer } from 'node:stream/consumers';
import { setImmediate } from 'node:timers/promises';

import { describe, expect, it, vi } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';
import type { Readable } from 'node:stream';

import { toArchiveStream } from './archive-stream.ts';

const streamResponse = (response: Response): BellResult<Readable> =>
{
  return toArchiveStream({ answer: { success: true, value: response }, archiveText: 'the spec archive' });
};

describe('toArchiveStream', () =>
{
  it('answers a stream of the bytes of the body', async () =>
  {
    const stream = streamResponse(new Response('archive bytes'));

    expect(stream.success ? (await buffer(stream.value)).toString('utf8') : null).toBe('archive bytes');
  });

  it('passes on a failed answer as it is', () =>
  {
    const answer: BellResult<Response> = {
      success: false,
      error: { code: 'toolchain-unavailable', message: 'The archive is closed.', fix: 'Try again later.' },
    };

    expect(toArchiveStream({ answer: answer, archiveText: 'the spec archive' })).toEqual(answer);
  });

  it('keeps the error of a body that breaks off before the read for the reader, with no uncaught exception', async () =>
  {
    const body = new ReadableStream({
      start: (controller) =>
      {
        controller.error(new Error('connection reset'));
      },
    });
    const stream = streamResponse(new Response(body));

    if (!stream.success)
    {
      throw new Error(stream.error.message);
    }

    // An error event without a listener throws out of emit, uncaught, which the spy sees.
    const emit = vi.spyOn(stream.value, 'emit');

    await setImmediate();

    expect(emit).toHaveBeenCalledWith('error', expect.any(Error));
    expect(emit.mock.results.filter((result) => result.type === 'throw')).toEqual([]);
    await expect(buffer(stream.value)).rejects.toThrow('connection reset');
  });

  it('answers internal for a response without a body, naming the archive', () =>
  {
    const stream = streamResponse(new Response(null));

    expect(stream).toEqual({
      success: false,
      error: {
        code: 'internal',
        message: 'The registry answered the spec archive without a body.',
        fix:
          'Run the command again. When the registry keeps answering the spec archive without a body, report it to the maintainers of the registry.',
      },
    });
  });
});
