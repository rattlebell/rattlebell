import { buffer } from 'node:stream/consumers';

import { describe, expect, it } from 'vitest';

import { toArchiveStream } from './archive-stream.ts';

describe('toArchiveStream', () =>
{
  it('answers a stream of the bytes of the body', async () =>
  {
    const stream = toArchiveStream({ response: new Response('archive bytes'), archiveText: 'the spec archive' });

    expect(stream.success ? (await buffer(stream.value)).toString('utf8') : null).toBe('archive bytes');
  });

  it('answers internal for a response without a body, naming the archive', () =>
  {
    const stream = toArchiveStream({ response: new Response(null), archiveText: 'the spec archive' });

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
