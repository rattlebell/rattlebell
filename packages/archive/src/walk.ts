import type { Readable } from 'node:stream';

import { Parser } from 'tar';
import type { ReadEntry } from 'tar';

import type { ArchiveCompression } from './decompress.ts';
import type { ArchiveEntry } from './rules.ts';

import { createArchiveDecompressor } from './decompress.ts';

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

export const toArchiveEntry = (readEntry: ReadEntry): ArchiveEntry =>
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
    // The parser inflates on its own a tar that starts with the magic bytes of zstd or gzip, outside the count of the
    // decompressed bound: zstd is turned off here, and a tar that starts with gzip is refused before the parser,
    // whichever compression wraps the tar.
    const parser = new Parser({ strict: true, zstd: false });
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

    const gatherEntryBytes = (readEntry: ReadEntry, entry: ArchiveEntry): void =>
    {
      const chunks: Buffer[] = [];
      let gatheredByteCount = 0;
      readEntry.on('data', (chunk: Buffer) =>
      {
        gatheredByteCount += chunk.length;

        if (gatheredByteCount > entry.sizeBytes)
        {
          failWalk({ reason: 'unreadable', cause: 'an entry holds more bytes than its size' });

          return;
        }

        chunks.push(chunk);
      });
      readEntry.on('end', () =>
      {
        if (settled)
        {
          return;
        }

        if (params.visitor.takeEntryBytes(entry, Buffer.concat(chunks)) === 'stop')
        {
          finishWalk();
        }
      });
    };

    const takeReadEntry = (readEntry: ReadEntry): void =>
    {
      if (settled)
      {
        readEntry.resume();

        return;
      }

      // The parser slices the body by the header size, which takes the local pax size. readEntry.size takes the global
      // pax size over that, so the two differ when an archive sets both.
      const bodySizeBytes = readEntry.header.size ?? 0;

      if (!Number.isSafeInteger(bodySizeBytes) || bodySizeBytes < 0)
      {
        failWalk({
          reason: 'unreadable',
          cause: 'an entry declares a size that is no non-negative whole number of bytes',
        });

        return;
      }

      if (readEntry.size !== bodySizeBytes)
      {
        failWalk({ reason: 'unreadable', cause: 'an entry declares two sizes' });

        return;
      }

      const entry = toArchiveEntry(readEntry);

      // A global pax header puts a link target on each entry after it, past the check of the parser. The extraction of
      // tar reserves that path for a file too, and waits for ever when it is a folder above the file.
      if (readEntry.linkpath !== undefined && (entry.kind === 'file' || entry.kind === 'directory'))
      {
        failWalk({ reason: 'unreadable', cause: 'an entry that is no link declares a link target' });

        return;
      }

      const decision = params.visitor.decideEntry(entry);

      switch (decision.kind)
      {
        case 'skip':
          readEntry.resume();

          return;
        case 'read':
          gatherEntryBytes(readEntry, entry);

          return;
        case 'stop':
          readEntry.resume();
          finishWalk();

          return;
        case 'refuse':
          readEntry.resume();
          failWalk({ reason: 'refused', refusal: decision.refusal });

          return;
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
        parser.write(chunk);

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
      parser.write(heldBytes);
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
    parser.on('entry', takeReadEntry);
    // The parser keeps every byte after the end-of-archive marker in one growing buffer, so the decompressor stops there.
    parser.on('eof', () =>
    {
      decompressor.destroy();
      parser.end();
    });
    parser.on('error', (error: Error) =>
    {
      failWalk({ reason: 'unreadable', cause: error.message });
    });
    parser.on('end', finishWalk);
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
        parser.write(leadingBytes);
      }

      parser.end();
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
