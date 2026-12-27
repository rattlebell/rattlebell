import type { FileHandle } from 'node:fs/promises';
import type { Readable } from 'node:stream';

import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { Integrity } from '@rattlebell/contract/versions';

import type { StreamIntegrity } from './integrity.ts';

import { open, rm } from 'node:fs/promises';

import { toErrorMessage } from './error-message.ts';
import { buildStreamIntegrityHasher } from './integrity.ts';

type StreamRead =
  | { kind: 'chunk'; value: unknown; }
  | { kind: 'end'; }
  | { kind: 'failed'; cause: string; };

// No right to execute, since nobody may start a file before its bytes are verified. Everybody may read it: the platform
// check hands an archive it spooled to a process of another user.
const SPOOL_FILE_MODE = 0o644;

export const buildStreamFailure = (fileText: string, cause: string): BellError =>
{
  return {
    code: 'internal',
    message: `Reading ${fileText} failed: ${cause}.`,
    fix:
      'Run the same command again; if it keeps failing, report the command and this message to the maintainers of rattlebell.',
  };
};

const buildWriteFailure = (fileText: string, cause: string): BellError =>
{
  return {
    code: 'internal',
    message: `Writing ${fileText} failed: ${cause}.`,
    fix:
      'Make sure the target folder is writable and the disk has space, then run the same command again; if it keeps failing, report the command and this message to the maintainers of rattlebell.',
  };
};

export const attemptFileWrite = async <T>(fileText: string, call: () => Promise<T>): Promise<BellResult<T>> =>
{
  try
  {
    return { success: true, value: await call() };
  }
  catch (e)
  {
    return { success: false, error: buildWriteFailure(fileText, toErrorMessage(e)) };
  }
};

const readNextChunk = async (chunks: AsyncIterator<unknown>): Promise<StreamRead> =>
{
  try
  {
    const next = await chunks.next();

    return next.done === true ? { kind: 'end' } : { kind: 'chunk', value: next.value };
  }
  catch (e)
  {
    return { kind: 'failed', cause: toErrorMessage(e) };
  }
};

const toChunkBuffer = (value: unknown): Buffer =>
{
  if (typeof value === 'string')
  {
    return Buffer.from(value);
  }

  if (value instanceof Uint8Array)
  {
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  }

  throw new Error('The stream of a served file yielded a chunk that is neither bytes nor text.');
};

// The one loop over the chunks of a served file: it hashes them, stops as soon as findSizeFault refuses the bytes so far,
// so an endless stream never fills the memory or the disk, and awaits the sink before it reads the next chunk. Destroys
// the stream when it stops early.
export const drainServedFile = async (params: {
  stream: Readable;
  // What an error calls the file, such as `the archive stream`.
  fileText: string;
  findSizeFault: (sizeBytes: number) => BellError | null;
  writeChunk: (chunk: Buffer) => Promise<BellResult<null>>;
}): Promise<BellResult<StreamIntegrity>> =>
{
  const hasher = buildStreamIntegrityHasher();
  const chunks = params.stream[Symbol.asyncIterator]();
  let read = await readNextChunk(chunks);

  while (read.kind === 'chunk')
  {
    const chunk = toChunkBuffer(read.value);
    const sizeFault = params.findSizeFault(hasher.update(chunk));

    if (sizeFault !== null)
    {
      params.stream.destroy();

      return { success: false, error: sizeFault };
    }

    const written = await params.writeChunk(chunk);

    if (!written.success)
    {
      params.stream.destroy();

      return written;
    }

    read = await readNextChunk(chunks);
  }

  if (read.kind === 'failed')
  {
    return { success: false, error: buildStreamFailure(params.fileText, read.cause) };
  }

  return { success: true, value: hasher.finish() };
};

// Opens a new file for the stream; the stream is destroyed where none can be made, such as over a file that stands.
export const openSpoolFile = async (params: {
  stream: Readable;
  filePath: string;
  fileText: string;
}): Promise<BellResult<FileHandle>> =>
{
  const opened = await attemptFileWrite(params.fileText, () => open(params.filePath, 'wx', SPOOL_FILE_MODE));

  if (!opened.success)
  {
    params.stream.destroy();
  }

  return opened;
};

// Hands the drain a sink into the file and closes the file whatever the drain answers.
export const drainIntoSpoolFile = async (params: {
  file: FileHandle;
  fileText: string;
  drain: (writeChunk: (chunk: Buffer) => Promise<BellResult<null>>) => Promise<BellResult<StreamIntegrity>>;
}): Promise<BellResult<StreamIntegrity>> =>
{
  const drained = await params.drain((chunk) =>
  {
    return attemptFileWrite(params.fileText, async () =>
    {
      await params.file.writeFile(chunk);

      return null;
    });
  });
  const closed = await attemptFileWrite(params.fileText, () => params.file.close());

  if (!drained.success)
  {
    return drained;
  }

  return closed.success ? drained : closed;
};

const buildMismatchError = (message: string): BellError =>
{
  return {
    code: 'integrity-mismatch',
    message: message,
    fix:
      'Run the same command again; if it keeps failing, report the command and this message to the maintainers of rattlebell.',
  };
};

const findMismatch = (params: {
  actual: StreamIntegrity;
  expectedIntegrity: Integrity;
  expectedSizeBytes: number;
  fileText: string;
}): BellError | null =>
{
  if (params.actual.sizeBytes !== params.expectedSizeBytes)
  {
    return buildMismatchError(
      `rattlebell got ${params.actual.sizeBytes} bytes of ${params.fileText}, but ${params.expectedSizeBytes} were expected.`,
    );
  }

  if (params.actual.integrity !== params.expectedIntegrity)
  {
    return buildMismatchError(
      `rattlebell got ${params.fileText} with the integrity ${params.actual.integrity}, but ${params.expectedIntegrity} was expected.`,
    );
  }

  return null;
};

// Writes the stream into a new file that nobody can execute and answers success only for the very bytes expected. Leaves
// no file of its own behind on a failure, and never touches one that stood at the path before.
export const spoolVerifiedFile = async (params: {
  stream: Readable;
  filePath: string;
  expectedIntegrity: Integrity;
  expectedSizeBytes: number;
  // What an error calls the file, such as `the program serve`.
  fileText: string;
}): Promise<BellResult<null>> =>
{
  const opened = await openSpoolFile(params);

  if (!opened.success)
  {
    return opened;
  }

  const drained = await drainIntoSpoolFile({
    file: opened.value,
    fileText: params.fileText,
    drain: (writeChunk) =>
    {
      return drainServedFile({
        stream: params.stream,
        fileText: params.fileText,
        findSizeFault: (sizeBytes) =>
        {
          return sizeBytes > params.expectedSizeBytes
            ? buildMismatchError(
              `rattlebell got more than the ${params.expectedSizeBytes} bytes expected of ${params.fileText}.`,
            )
            : null;
        },
        writeChunk: writeChunk,
      });
    },
  });
  const fault = drained.success ? findMismatch({ ...params, actual: drained.value }) : drained.error;

  if (fault !== null)
  {
    // The fault stands whether the file goes or not: it can start in neither case.
    await attemptFileWrite(params.fileText, () => rm(params.filePath, { force: true }));

    return { success: false, error: fault };
  }

  return { success: true, value: null };
};
