import { createReadStream } from 'node:fs';
import { mkdir, open } from 'node:fs/promises';
import type { Readable } from 'node:stream';

import { extract } from 'tar';

import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { Integrity } from '@rattlebell/contract/versions';

import type { ArchiveCompression } from './decompress.ts';
import type { StreamIntegrity } from './integrity.ts';
import type { ArchiveRefusal, ArchiveRules } from './rules.ts';

import { createArchiveDecompressor } from './decompress.ts';
import { toErrorMessage } from './error-message.ts';
import { drainArchiveStream, readArchiveEntries } from './inspect.ts';
import { buildArchiveRefusalError } from './rules.ts';

const EXTRACTED_ENTRY_TYPES = ['File', 'OldFile', 'ContiguousFile', 'Directory'];

const buildWriteFailure = (cause: string): BellError =>
{
  return {
    code: 'internal',
    message: `Writing the unpacked archive failed: ${cause}.`,
    fix:
      'Make sure the target folder is writable and the disk has space, then run the same command again; if it keeps failing, report the command and this message to the maintainers of rattlebell.',
  };
};

const attemptArchiveWrite = async <T>(call: () => Promise<T>): Promise<BellResult<T>> =>
{
  try
  {
    return { success: true, value: await call() };
  }
  catch (e)
  {
    return { success: false, error: buildWriteFailure(toErrorMessage(e)) };
  }
};

// Writes the archive stream into a new file as it arrives, so an archive of any size takes the memory of one chunk.
const spoolArchiveStream = async (params: {
  stream: Readable;
  archiveFilePath: string;
  expectedSizeBytes: number | null;
  rules: ArchiveRules;
}): Promise<BellResult<StreamIntegrity>> =>
{
  const opened = await attemptArchiveWrite(() => open(params.archiveFilePath, 'wx'));

  if (!opened.success)
  {
    params.stream.destroy();

    return opened;
  }

  const drained = await drainArchiveStream({
    stream: params.stream,
    rules: params.rules,
    expectedSizeBytes: params.expectedSizeBytes,
    writeChunk: (chunk) =>
    {
      return attemptArchiveWrite(async () =>
      {
        await opened.value.writeFile(chunk);

        return null;
      });
    },
  });
  const closed = await attemptArchiveWrite(() => opened.value.close());

  if (!drained.success)
  {
    return drained;
  }

  if (!closed.success)
  {
    return closed;
  }

  return drained;
};

const extractArchiveFile = (params: {
  archiveFilePath: string;
  targetFolderPath: string;
  compression: ArchiveCompression;
}): Promise<void> =>
{
  return new Promise((resolve, reject) =>
  {
    const source = createReadStream(params.archiveFilePath);
    const decompressor = createArchiveDecompressor(params.compression);
    const extraction = extract({
      cwd: params.targetFolderPath,
      strict: true,
      preservePaths: false,
      preserveOwner: false,
      fmode: 0o644,
      dmode: 0o755,
      processUmask: 0o022,
      umask: 0o022,
      // The decompressor above already inflated the archive, so the tar below it is plain. Left to sniff, tar inflates a
      // second time when those plain bytes begin with the magic of zstd or brotli, and writes the entries of that inner
      // archive, which the walk that validated the same bytes with zstd and brotli off never saw. Off here too, so the
      // files written are the files validated.
      zstd: false,
      brotli: false,
      filter: (_, entry) => 'type' in entry && EXTRACTED_ENTRY_TYPES.includes(entry.type),
    });
    // As in walkArchive: the parser keeps every byte after the end-of-archive marker in one growing buffer, so the
    // read stops there; the source goes first, so nothing writes into the destroyed decompressor.
    extraction.on('eof', () =>
    {
      source.unpipe(decompressor);
      source.destroy();
      decompressor.unpipe(extraction);
      decompressor.destroy();
      extraction.end();
    });
    source.on('error', reject);
    decompressor.on('error', reject);
    extraction.on('error', reject);
    extraction.on('close', () =>
    {
      resolve();
    });
    source.pipe(decompressor).pipe(extraction);
  });
};

// Spools the archive into its file and compares its integrity, reading no entry. Deletes nothing: a refused archive
// leaves its file, whole or in part, to the caller.
export const spoolVerifiedArchive = async (params: {
  stream: Readable;
  // A path where no file stands yet.
  archiveFilePath: string;
  expectedIntegrity: Integrity;
  // The size the caller expects of the archive, such as the one the registry lists; null for none.
  expectedSizeBytes: number | null;
  rules: ArchiveRules;
}): Promise<BellResult<null>> =>
{
  const spooled = await spoolArchiveStream({
    stream: params.stream,
    archiveFilePath: params.archiveFilePath,
    expectedSizeBytes: params.expectedSizeBytes,
    rules: params.rules,
  });

  if (!spooled.success)
  {
    return spooled;
  }

  if (spooled.value.integrity !== params.expectedIntegrity)
  {
    const refusal: ArchiveRefusal = {
      kind: 'integrity-mismatch',
      actualIntegrity: spooled.value.integrity,
      expectedIntegrity: params.expectedIntegrity,
    };

    return { success: false, error: buildArchiveRefusalError(refusal, params.rules) };
  }

  return { success: true, value: null };
};

// Spools the archive into its file, compares the integrity before it reads a single entry, admits every entry, lets
// the caller check the unpacked size, and only then writes the target folder. Deletes nothing: the caller hands it a
// fresh folder for the archive file and the target, and deletes that folder whatever it answers.
export const unpackArchive = async (params: {
  stream: Readable;
  // A path where no file stands yet.
  archiveFilePath: string;
  targetFolderPath: string;
  expectedIntegrity: Integrity;
  // The size the caller expects of the archive, such as the one the registry lists; null for none.
  expectedSizeBytes: number | null;
  rules: ArchiveRules;
  // Runs once every entry is admitted, before the first file is written; an error is answered as it is.
  validateUnpackedSize: (unpackedBytes: number) => Promise<BellError | null>;
}): Promise<BellResult<null>> =>
{
  const spooled = await spoolVerifiedArchive({
    stream: params.stream,
    archiveFilePath: params.archiveFilePath,
    expectedIntegrity: params.expectedIntegrity,
    expectedSizeBytes: params.expectedSizeBytes,
    rules: params.rules,
  });

  if (!spooled.success)
  {
    return spooled;
  }

  const contents = await readArchiveEntries(createReadStream(params.archiveFilePath), params.rules);

  if (!contents.success)
  {
    return contents;
  }

  const sizeRefusal = await params.validateUnpackedSize(contents.value.unpackedBytes);

  if (sizeRefusal !== null)
  {
    return { success: false, error: sizeRefusal };
  }

  const created = await attemptArchiveWrite(() => mkdir(params.targetFolderPath, { recursive: true }));

  if (!created.success)
  {
    return created;
  }

  const extracted = await attemptArchiveWrite(() =>
    extractArchiveFile({
      archiveFilePath: params.archiveFilePath,
      targetFolderPath: params.targetFolderPath,
      compression: params.rules.compression,
    })
  );

  if (!extracted.success)
  {
    return extracted;
  }

  return { success: true, value: null };
};
