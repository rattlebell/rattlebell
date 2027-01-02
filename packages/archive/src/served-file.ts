import type { Readable } from 'node:stream';

import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { Integrity, SizedIntegrity } from '@rattlebell/contract/versions';

import { open } from 'node:fs/promises';

import { toErrorMessage } from './error-message.ts';
import { buildStreamIntegrityHasher } from './integrity.ts';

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

// The one loop over the chunks of a served file: it hashes them, stops as soon as findSizeFault refuses the bytes so far,
// so an endless stream never fills the memory or the disk, and awaits the sink before it reads the next chunk. Leaving
// the loop early destroys the stream.
export const drainServedFile = async (params: {
  // Of bytes: no encoding is set on it.
  stream: Readable;
  // What an error calls the file, such as `the archive stream`.
  fileText: string;
  findSizeFault: (sizeBytes: number) => BellError | null;
  writeChunk: (chunk: Buffer) => Promise<BellResult<null>>;
}): Promise<BellResult<SizedIntegrity>> =>
{
  const hasher = buildStreamIntegrityHasher();

  try
  {
    // A stream without an encoding yields Buffers, which the type of Readable does not say.
    for await (const chunk of params.stream as AsyncIterable<Buffer>)
    {
      const sizeFault = params.findSizeFault(hasher.update(chunk));

      if (sizeFault !== null)
      {
        return { success: false, error: sizeFault };
      }

      const written = await params.writeChunk(chunk);

      if (!written.success)
      {
        return written;
      }
    }
  }
  catch (e)
  {
    return { success: false, error: buildStreamFailure(params.fileText, toErrorMessage(e)) };
  }

  return { success: true, value: hasher.finish() };
};

// drainServedFile over one stream, which takes what the caller does with each chunk.
type ServedFileDrain = (
  writeChunk: (chunk: Buffer) => Promise<BellResult<null>>,
) => Promise<BellResult<SizedIntegrity>>;

// Drains the stream into a new file, closes the file whatever the drain answers, and asks findMismatch last. Destroys
// the stream where no file can be made, such as over one that stands. Deletes nothing: a refused file stays, whole or in
// part, to the caller.
export const spoolServedFile = async (params: {
  stream: Readable;
  // A path where no file stands yet.
  filePath: string;
  fileText: string;
  drain: ServedFileDrain;
  findMismatch: (actual: SizedIntegrity) => BellError | null;
}): Promise<BellResult<null>> =>
{
  // The stream may fail while the target opens, before the drain listens to it, and an error with no listener ends the
  // process. The drain still reports that error.
  params.stream.on('error', () =>
  {
  });

  const opened = await attemptFileWrite(params.fileText, () => open(params.filePath, 'wx', SPOOL_FILE_MODE));

  if (!opened.success)
  {
    params.stream.destroy();

    return opened;
  }

  const drained = await params.drain((chunk) =>
  {
    return attemptFileWrite(params.fileText, async () =>
    {
      await opened.value.writeFile(chunk);

      return null;
    });
  });
  const closed = await attemptFileWrite(params.fileText, () => opened.value.close());

  if (!drained.success)
  {
    return drained;
  }

  if (!closed.success)
  {
    return closed;
  }

  const mismatch = params.findMismatch(drained.value);

  return mismatch === null ? { success: true, value: null } : { success: false, error: mismatch };
};

export type ServedFileBytes = SizedIntegrity & { bytes: Buffer; };

// The bytes of a small served file in memory, which the drain bounds.
export const gatherServedFile = async (drain: ServedFileDrain): Promise<BellResult<ServedFileBytes>> =>
{
  const chunks: Buffer[] = [];
  const drained = await drain((chunk) =>
  {
    chunks.push(chunk);

    return Promise.resolve({ success: true, value: null });
  });

  return drained.success ? { success: true, value: { ...drained.value, bytes: Buffer.concat(chunks) } } : drained;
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
  actual: SizedIntegrity;
  expectedIntegrity: Integrity;
  expectedSizeBytes: number | null;
  fileText: string;
}): BellError | null =>
{
  if (params.expectedSizeBytes !== null && params.actual.sizeBytes !== params.expectedSizeBytes)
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

type ExpectedFile = {
  stream: Readable;
  expectedIntegrity: Integrity;
  // null where nothing names the size, for a stream that cannot run on without end.
  expectedSizeBytes: number | null;
  // What an error calls the file, such as `the program serve`.
  fileText: string;
};

const buildExpectedFileDrain = (file: ExpectedFile): ServedFileDrain =>
{
  return (writeChunk) =>
  {
    return drainServedFile({
      stream: file.stream,
      fileText: file.fileText,
      findSizeFault: (sizeBytes) =>
      {
        return file.expectedSizeBytes !== null && sizeBytes > file.expectedSizeBytes
          ? buildMismatchError(
            `rattlebell got more than the ${file.expectedSizeBytes} bytes expected of ${file.fileText}.`,
          )
          : null;
      },
      writeChunk: writeChunk,
    });
  };
};

// Spools the stream into a file that nobody can execute and answers success only for the very bytes expected.
export const spoolVerifiedFile = (params: ExpectedFile & { filePath: string; }): Promise<BellResult<null>> =>
{
  return spoolServedFile({
    stream: params.stream,
    filePath: params.filePath,
    fileText: params.fileText,
    drain: buildExpectedFileDrain(params),
    findMismatch: (actual) => findMismatch({ ...params, actual: actual }),
  });
};

// As spoolVerifiedFile, for a small file that is read from memory.
export const gatherVerifiedFile = async (file: ExpectedFile): Promise<BellResult<Buffer>> =>
{
  const gathered = await gatherServedFile(buildExpectedFileDrain(file));

  if (!gathered.success)
  {
    return gathered;
  }

  const mismatch = findMismatch({ ...file, actual: gathered.value });

  return mismatch === null ? { success: true, value: gathered.value.bytes } : { success: false, error: mismatch };
};
