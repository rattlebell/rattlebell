import { Readable } from 'node:stream';

import type { BellError, BellResult } from '@rattlebell/contract/errors';

import { toServedFileBody } from '@rattlebell/archive/served-file-stream';

const MAX_RESUMES = 2;

type Download = {
  fileText: string;
  sizeBytes: number;
  fetch: (offsetBytes?: number) => Promise<BellResult<Response>>;
};

type Part = {
  body: ReadableStream<Uint8Array>;
  skipBytes: number;
};

// A server may ignore Range and send the whole file. Skip exactly what went to the store already.
// A partial answer has to start where the last one ended and name the same end and total.
const fetchPart = async (download: Download, offset?: number): Promise<BellResult<Part>> =>
{
  const answer = await download.fetch(offset);

  if (!answer.success)
  {
    return answer;
  }

  const body = toServedFileBody({ answer: answer, fileText: download.fileText });

  if (!body.success)
  {
    return body;
  }

  const { status, headers } = answer.value;

  if (status === 200)
  {
    return { success: true, value: { body: body.value, skipBytes: offset ?? 0 } };
  }

  const range = `bytes ${offset ?? 0}-${download.sizeBytes - 1}/${download.sizeBytes}`;

  if (
    status === 206
    && headers.get('content-range')?.toLowerCase() === range
    && (headers.get('content-encoding') ?? 'identity').toLowerCase() === 'identity'
  )
  {
    return { success: true, value: { body: body.value, skipBytes: 0 } };
  }

  void body.value.cancel().catch(() => undefined);

  return {
    success: false,
    error: {
      code: 'toolchain-unavailable',
      message: `The registry did not answer with the requested bytes of ${download.fileText}.`,
      fix: 'Run the command again. If the registry keeps sending another range, report it to its maintainers.',
    },
  };
};

// Only a failed read that made progress warrants another request. The store still sees one stream,
// so it bounds the size and checks the integrity of all the bytes together before unpacking.
export const downloadCompilerArchive = async <T>(
  params: Download & { addToStore: (archive: Readable) => Promise<BellResult<T>>; },
): Promise<BellResult<T>> =>
{
  const first = await fetchPart(params);

  if (!first.success)
  {
    return first;
  }

  let reader = first.value.body.getReader();
  let stopped = false;
  let refusal: BellError | null = null;

  const read = async function*(): AsyncGenerator<Uint8Array>
  {
    let received = 0;
    let skip = 0;
    let previous = 0;
    let resumes = 0;

    while (!stopped)
    {
      let chunk;

      try
      {
        chunk = await reader.read();
      }
      catch (error)
      {
        if (stopped || (error instanceof Error && error.name === 'AbortError'))
        {
          throw error;
        }

        if (received === previous || received >= params.sizeBytes || resumes === MAX_RESUMES)
        {
          refusal = {
            code: 'registry-unreachable',
            message: `The download of ${params.fileText} broke off after ${received} of ${params.sizeBytes} bytes.`,
            fix: 'Check the network connection and run the command again.',
          };
          throw error;
        }

        previous = received;
        resumes += 1;
        const next = await fetchPart(params, received);

        if (!next.success)
        {
          refusal = next.error;
          throw error;
        }

        reader = next.value.body.getReader();
        if (stopped)
        {
          void reader.cancel().catch(() => undefined);
          return;
        }

        skip = next.value.skipBytes;
        continue;
      }

      if (chunk.done)
      {
        return;
      }

      const bytes = chunk.value.subarray(skip);
      skip = Math.max(0, skip - chunk.value.byteLength);

      if (bytes.length > 0)
      {
        received += bytes.length;
        yield bytes;
      }
    }
  };

  try
  {
    const added = await params.addToStore(Readable.from(read(), { objectMode: false, highWaterMark: 1 }));

    return refusal === null ? added : { success: false, error: refusal };
  }
  finally
  {
    // The store may already have the archive, or may have run out of space before it could read it.
    stopped = true;
    void reader.cancel().catch(() => undefined);
  }
};
