import { buffer } from 'node:stream/consumers';
import { setImmediate } from 'node:timers/promises';

import { describe, expect, it, vi } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';
import type { Readable } from 'node:stream';

import { hasStoredBytes, toServedFileStream } from './served-file-stream.ts';

describe('hasStoredBytes', () =>
{
  it.each([
    { title: 'holds for an answer that names no encoding', headers: {}, expected: true },
    { title: 'holds for identity', headers: { 'content-encoding': 'identity' }, expected: true },
    { title: 'holds for identity in other letter case', headers: { 'content-encoding': 'Identity' }, expected: true },
    { title: 'fails for gzip', headers: { 'content-encoding': 'gzip' }, expected: false },
  ])('$title', ({ headers, expected }) =>
  {
    expect(hasStoredBytes(new Response('file bytes', { headers: headers }))).toBe(expected);
  });
});

const streamResponse = (response: Response): BellResult<Readable> =>
{
  return toServedFileStream({ answer: { success: true, value: response }, fileText: 'the spec file' });
};

describe('toServedFileStream', () =>
{
  it('answers a stream of the bytes of the body', async () =>
  {
    const stream = streamResponse(new Response('file bytes'));

    expect(stream.success ? (await buffer(stream.value)).toString('utf8') : null).toBe('file bytes');
  });

  it('passes on a failed answer as it is', () =>
  {
    const answer: BellResult<Response> = {
      success: false,
      error: { code: 'toolchain-unavailable', message: 'The archive is closed.', fix: 'Try again later.' },
    };

    expect(toServedFileStream({ answer: answer, fileText: 'the spec file' })).toEqual(answer);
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
    await expect(buffer(stream.value)).rejects.toThrow(/^the connection of the download broke off$/u);
  });

  it('words a body that breaks off during the read itself, without the message of the connection', async () =>
  {
    const chunks = [Buffer.from('file')];
    const body = new ReadableStream<Uint8Array>({
      pull: (controller) =>
      {
        const chunk = chunks.shift();

        if (chunk === undefined)
        {
          controller.error(new Error('The connection to https://storage.example.com/file?signature=secret broke.'));
        }
        else
        {
          controller.enqueue(chunk);
        }
      },
    });
    const stream = streamResponse(new Response(body));

    if (!stream.success)
    {
      throw new Error(stream.error.message);
    }

    await expect(buffer(stream.value)).rejects.toThrow(/^the connection of the download broke off$/u);
  });

  it('cancels the body when the reader destroys the stream', async () =>
  {
    const cancel = vi.fn<() => void>();
    const stream = streamResponse(new Response(new ReadableStream({ cancel: cancel })));

    if (!stream.success)
    {
      throw new Error(stream.error.message);
    }

    stream.value.destroy();

    await vi.waitFor(() =>
    {
      expect(cancel).toHaveBeenCalledOnce();
    });
  });

  it('answers internal for a response without a body, naming the file', () =>
  {
    const stream = streamResponse(new Response(null));

    expect(stream).toEqual({
      success: false,
      error: {
        code: 'internal',
        message: 'The registry answered the spec file without a body.',
        fix:
          'Run the command again. When the registry keeps answering the spec file without a body, report it to the maintainers of the registry.',
      },
    });
  });
});
