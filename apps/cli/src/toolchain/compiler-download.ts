import { Readable } from 'node:stream';

import type { BellError, BellResult } from '@rattlebell/contract/errors';

import type { SavedPrefix } from '../lib/partial-download.ts';
import type { ArchiveSource } from '../lib/unpacked-archive-store.ts';

import { toServedFileBody } from '@rattlebell/archive/served-file-stream';

import { discardPrefix, openSavedPrefix, savePrefix } from '../lib/partial-download.ts';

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

type StoreDownload<T> = Download & {
  folderPath: string;
  addToStore: (source: ArchiveSource) => Promise<BellResult<T>>;
  onResume: (offset: number) => void;
  // Counts each byte once, even if a retry sends some of them again. The final count requires EOF.
  onProgress: (received: number) => void;
};

const readPrefix = async function*(prefix: SavedPrefix): AsyncGenerator<Uint8Array>
{
  let left = prefix.sizeBytes;

  while (left > 0)
  {
    const bytes = Buffer.alloc(Math.min(left, 64 * 1024));
    const { bytesRead } = await prefix.file.read(bytes);

    if (bytesRead === 0)
    {
      throw new Error('The saved part of the archive ended early.');
    }

    left -= bytesRead;
    yield bytes.subarray(0, bytesRead);
  }
};

// Only a failed read that made progress warrants another request. The store still sees one stream,
// so it bounds the size and checks the integrity of all the bytes together before unpacking.
const downloadIntoStore = async <T>(
  params: StoreDownload<T>,
  saved: SavedPrefix | null,
): Promise<BellResult<T>> =>
{
  const first = await fetchPart(params, saved?.sizeBytes);

  if (!first.success)
  {
    if (saved !== null && first.error.code === 'toolchain-unavailable')
    {
      await discardPrefix(params.folderPath, saved);
    }

    return first;
  }

  // With a whole answer we can start afresh. Only a later reconnect in this run must skip bytes.
  const prefix = first.value.skipBytes === 0 ? saved : null;

  if (saved !== null && prefix === null)
  {
    await discardPrefix(params.folderPath, saved);
  }

  let reader = first.value.body.getReader();
  let stopped = false;
  let refusal: BellError | null = null;

  const read = async function*(): AsyncGenerator<Uint8Array>
  {
    if (prefix !== null)
    {
      params.onResume(prefix.sizeBytes);

      try
      {
        yield* readPrefix(prefix);
      }
      catch (error)
      {
        refusal = {
          code: 'file-system-failed',
          message: `The saved part of ${params.fileText} could not be read.`,
          fix: 'Run the command again to download the whole archive.',
        };
        throw error;
      }
    }

    let received = prefix?.sizeBytes ?? 0;
    let skip = 0;
    let previous = received;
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
        if (received === params.sizeBytes)
        {
          params.onProgress(received);
        }

        return;
      }

      const bytes = chunk.value.subarray(skip);
      skip = Math.max(0, skip - chunk.value.byteLength);

      if (bytes.length > 0)
      {
        received += bytes.length;
        if (received < params.sizeBytes)
        {
          params.onProgress(received);
        }

        yield bytes;
      }
    }
  };

  try
  {
    const canKeep = (): boolean => refusal?.code === 'registry-unreachable' || refusal?.code === 'rate-limited';
    const added = await params.addToStore({
      archive: Readable.from(read(), { objectMode: false, highWaterMark: 1 }),
      onUnpackFailure: async (archiveFilePath) =>
      {
        if (canKeep())
        {
          await savePrefix(params.folderPath, archiveFilePath, params.sizeBytes);
        }
      },
    });

    if (added.success)
    {
      await discardPrefix(params.folderPath);
    }
    else if (prefix !== null && !canKeep() && added.error.code !== 'disk-space-insufficient')
    {
      await discardPrefix(params.folderPath, prefix);
    }

    return refusal === null ? added : { success: false, error: refusal };
  }
  finally
  {
    // The store may already have the archive, or may have run out of space before it could read it.
    stopped = true;
    void reader.cancel().catch(() => undefined);
  }
};

export const downloadCompilerArchive = async <T>(params: StoreDownload<T>): Promise<BellResult<T>> =>
{
  const saved = await openSavedPrefix(params.folderPath, params.sizeBytes);

  try
  {
    return await downloadIntoStore(params, saved);
  }
  finally
  {
    await saved?.file.close();
  }
};
