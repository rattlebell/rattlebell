import type { Readable } from 'node:stream';

import type { EntryData, ParseEvent } from 'tar/core';
import { Parser } from 'tar/core';

import type { ArchiveCompression } from './decompress.ts';
import type { ArchiveEntry } from './rules.ts';

import { createArchiveDecompressor } from './decompress.ts';
import { toErrorMessage } from './error-message.ts';

export type ArchiveWalkLimits = {
  compressedMaxBytes: number;
  decompressedMaxBytes: number;
};

export type ArchiveWalkFailure<TRefusal> =
  | { reason: 'compressed-too-large' | 'decompressed-too-large'; }
  | { reason: 'unreadable' | 'source-failed'; cause: string; }
  | { reason: 'aborted'; }
  | { reason: 'refused'; refusal: TRefusal; };

export type ArchiveWalkResult<TValue, TRefusal> =
  | { success: true; value: TValue; }
  | { success: false; failure: ArchiveWalkFailure<TRefusal>; };

// What the walk does with an entry, decided from its header alone. On read, the walk gathers exactly the bytes of the
// entry and hands them to takeEntryBytes.
export type ArchiveEntryDecision<TRefusal> =
  | { kind: 'skip'; }
  | { kind: 'read'; }
  | { kind: 'stop'; }
  | { kind: 'refuse'; refusal: TRefusal; };

export type ArchiveVisitor<TValue, TRefusal> = {
  decideEntry: (entry: ArchiveEntry) => ArchiveEntryDecision<TRefusal>;
  takeEntryBytes: (entry: ArchiveEntry, bytes: Buffer) => 'continue' | 'stop';
  // The value of the walk once the archive ended or the visitor stopped it.
  finish: () => TValue;
};

const GZIP_MAGIC_BYTES = Buffer.from([0x1f, 0x8b]);

// The raw parser reads plain tar. The extractors from tar/core can also detect gzip, so the walk refuses its
// signature after decompression. The Node entry point of tar would also detect zstd and read a different archive.
export const tarReadOptions = { strict: true, platform: process.platform === 'win32' ? 'win32' : 'posix' } as const;

export const toArchiveEntry = (readEntry: EntryData): ArchiveEntry =>
{
  const header = {
    path: readEntry.path,
    sizeBytes: readEntry.size,
    isExecutable: ((readEntry.header.mode ?? 0) & 0o111) !== 0,
  };

  switch (readEntry.type)
  {
    case 'File':
    case 'OldFile':
    case 'ContiguousFile':
      return { ...header, kind: 'file' };
    case 'Directory':
      return { ...header, kind: 'directory' };
    case 'SymbolicLink':
    {
      // The parser refuses a link without a target before it hands the entry over.
      const targetName = readEntry.linkpath ?? '';
      const folderPrefix = readEntry.path.slice(0, readEntry.path.lastIndexOf('/') + 1);

      return targetName.includes('/')
        ? { ...header, kind: 'link' }
        : { ...header, kind: 'sibling-link', targetPath: `${folderPrefix}${targetName}` };
    }
    case 'Link':
      return { ...header, kind: 'link' };
    default:
      return { ...header, kind: 'other' };
  }
};

const toBuffer = (chunk: Buffer | string): Buffer =>
{
  return typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
};

export const walkArchive = <TValue, TRefusal>(params: {
  source: Readable;
  limits: ArchiveWalkLimits;
  compression: ArchiveCompression;
  signal?: AbortSignal;
  visitor: ArchiveVisitor<TValue, TRefusal>;
}): Promise<ArchiveWalkResult<TValue, TRefusal>> =>
{
  return new Promise((resolve) =>
  {
    const decompressor = createArchiveDecompressor(params.compression);
    const parser = new Parser(tarReadOptions);
    let compressedByteCount = 0;
    let decompressedByteCount = 0;
    // The first inflated bytes, held until they are enough to tell gzip; null once handed to the parser.
    let leadingBytes: Buffer | null = Buffer.alloc(0);
    let sourceEnded = false;
    let settled = false;

    const settle = (result: ArchiveWalkResult<TValue, TRefusal>): void =>
    {
      if (settled)
      {
        return;
      }

      settled = true;
      params.signal?.removeEventListener('abort', onAbort);
      params.source.destroy();
      decompressor.destroy();
      resolve(result);
    };

    const failWalk = (failure: ArchiveWalkFailure<TRefusal>): void =>
    {
      settle({ success: false, failure: failure });
    };

    const finishWalk = (): void =>
    {
      if (settled)
      {
        return;
      }

      settle({ success: true, value: params.visitor.finish() });
    };

    const onAbort = (): void =>
    {
      failWalk({ reason: 'aborted' });
    };

    let reading: { entry: ArchiveEntry; chunks: Uint8Array[]; size: number; } | undefined;

    const takeReadEntry = (readEntry: EntryData): void =>
    {
      const entry = toArchiveEntry(readEntry);

      if (!Number.isSafeInteger(entry.sizeBytes) || entry.sizeBytes < 0)
      {
        failWalk({
          reason: 'unreadable',
          cause: 'an entry declares a size that is no non-negative whole number of bytes',
        });

        return;
      }

      // tar applies a link target to a link alone. Refuse the field itself on a file or a folder.
      const linkTarget = readEntry.extended?.linkpath ?? readEntry.header.linkpath ?? '';

      if (linkTarget !== '' && (entry.kind === 'file' || entry.kind === 'directory'))
      {
        failWalk({ reason: 'unreadable', cause: 'an entry that is no link declares a link target' });

        return;
      }

      const decision = params.visitor.decideEntry(entry);

      switch (decision.kind)
      {
        case 'skip':
          return;
        case 'read':
          reading = { entry: entry, chunks: [], size: 0 };

          return;
        case 'stop':
          finishWalk();

          return;
        case 'refuse':
          failWalk({ reason: 'refused', refusal: decision.refusal });

          return;
      }
    };

    // Each event belongs to the entry at hand. A skip needs no storage, and a stop leaves the rest of the chunk unread.
    const drainParser = (): void =>
    {
      while (!settled)
      {
        let event: ParseEvent | undefined;

        try
        {
          event = parser.next();
        }
        catch (error)
        {
          failWalk({ reason: 'unreadable', cause: toErrorMessage(error) });

          return;
        }

        if (event === undefined)
        {
          return;
        }

        switch (event.type)
        {
          case 'entry':
            takeReadEntry(event.entry);
            break;
          case 'body':
            if (reading !== undefined)
            {
              reading.size += event.data.byteLength;

              if (reading.size > reading.entry.sizeBytes)
              {
                failWalk({ reason: 'unreadable', cause: 'an entry holds more bytes than its size' });

                return;
              }

              reading.chunks.push(event.data);
            }
            break;
          case 'entryEnd':
            if (reading !== undefined)
            {
              if (params.visitor.takeEntryBytes(reading.entry, Buffer.concat(reading.chunks)) === 'stop')
              {
                finishWalk();
              }

              reading = undefined;
            }
            break;
          case 'end':
            finishWalk();

            return;
        }
      }
    };

    const takeInflatedChunk = (chunk: Buffer): void =>
    {
      if (settled)
      {
        return;
      }

      decompressedByteCount += chunk.length;

      if (decompressedByteCount > params.limits.decompressedMaxBytes)
      {
        failWalk({ reason: 'decompressed-too-large' });

        return;
      }

      if (leadingBytes === null)
      {
        parser.push(chunk);
        drainParser();

        return;
      }

      const heldBytes = Buffer.concat([leadingBytes, chunk]);

      if (heldBytes.length < GZIP_MAGIC_BYTES.length)
      {
        leadingBytes = heldBytes;

        return;
      }

      if (heldBytes.subarray(0, GZIP_MAGIC_BYTES.length).equals(GZIP_MAGIC_BYTES))
      {
        failWalk({ reason: 'unreadable', cause: 'the tar inside the compression is compressed with gzip again' });

        return;
      }

      leadingBytes = null;
      parser.push(heldBytes);
      drainParser();
    };

    // Stays attached after the settle, so an error of the destroyed stream is never unhandled.
    params.source.on('error', (error: Error) =>
    {
      failWalk({ reason: 'source-failed', cause: error.message });
    });

    if (params.signal?.aborted === true)
    {
      failWalk({ reason: 'aborted' });

      return;
    }

    params.signal?.addEventListener('abort', onAbort);
    decompressor.on('error', (error: Error) =>
    {
      failWalk({ reason: 'unreadable', cause: error.message });
    });
    decompressor.on('data', takeInflatedChunk);
    decompressor.on('drain', () =>
    {
      params.source.resume();
    });
    decompressor.on('end', () =>
    {
      if (settled)
      {
        return;
      }

      if (leadingBytes !== null && leadingBytes.length > 0)
      {
        parser.push(leadingBytes);
      }

      parser.end();
      drainParser();
    });
    params.source.on('data', (chunk: Buffer | string) =>
    {
      if (settled)
      {
        return;
      }

      const bytes = toBuffer(chunk);
      compressedByteCount += bytes.length;

      if (compressedByteCount > params.limits.compressedMaxBytes)
      {
        failWalk({ reason: 'compressed-too-large' });

        return;
      }

      if (!decompressor.write(bytes))
      {
        params.source.pause();
      }
    });
    params.source.on('end', () =>
    {
      sourceEnded = true;

      if (!settled)
      {
        decompressor.end();
      }
    });
    // A source destroyed without an error ends no other way, so the walk would wait for it forever.
    params.source.on('close', () =>
    {
      if (!sourceEnded)
      {
        failWalk({ reason: 'source-failed', cause: 'the source closed before its end' });
      }
    });
  });
};
