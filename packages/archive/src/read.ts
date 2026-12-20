import type { Readable } from 'node:stream';

import type { ArchiveEntry } from './rules.ts';
import type { ArchiveEntryDecision, ArchiveVisitor, ArchiveWalkLimits, ArchiveWalkResult } from './walk.ts';
import { walkArchive } from './walk.ts';

export type ArchiveFile = {
  // As the tar header names it, relative to the root of the package.
  path: string;
  sizeBytes: number;
};

export type ArchiveFilePage = {
  files: ArchiveFile[];
  // The index of the first file after the page, in the order of the archive; null when no file follows.
  nextFileIndex: number | null;
};

export type ArchiveListRefusal = {
  reason: 'path-too-long';
  pathLength: number;
};

export type ArchiveFileRead =
  | { kind: 'missing'; }
  | { kind: 'too-large'; sizeBytes: number; }
  | { kind: 'found'; bytes: Buffer; };

// The largest archive the registry ever admitted, written out and not taken from the admission limits, so a lowered
// admission limit never hides the files of a version stored before it.
export const STORED_ARCHIVE_READ_LIMITS: ArchiveWalkLimits = {
  compressedMaxBytes: 50 * 1024 * 1024,
  // 250 MiB of files and at most 4096 bytes of header and padding for each of 20,000 files.
  decompressedMaxBytes: 250 * 1024 * 1024 + 20_000 * 4096,
};

const buildFileListVisitor = (params: {
  firstFileIndex: number;
  maxFileCount: number;
  maxPathLengthSum: number;
  maxPathLength: number;
}): ArchiveVisitor<ArchiveFilePage, ArchiveListRefusal> =>
{
  const files: ArchiveFile[] = [];
  let fileIndex = 0;
  let pathLengthSum = 0;
  let nextFileIndex: number | null = null;

  const decideFile = (entry: ArchiveEntry): ArchiveEntryDecision<ArchiveListRefusal> =>
  {
    const pastPageStart = fileIndex >= params.firstFileIndex;
    // A page holds at least one file, so only a page that holds one already ends by the sum of the path lengths.
    const pageFull = files.length === params.maxFileCount
      || (files.length > 0 && pathLengthSum + entry.path.length > params.maxPathLengthSum);

    if (pastPageStart && pageFull)
    {
      nextFileIndex = fileIndex;

      return { kind: 'stop' };
    }

    // The admission refuses such a path, so only an archive stored before that rule holds one.
    if (entry.path.length > params.maxPathLength)
    {
      return { kind: 'refuse', refusal: { reason: 'path-too-long', pathLength: entry.path.length } };
    }

    if (!pastPageStart)
    {
      return { kind: 'skip' };
    }

    files.push({ path: entry.path, sizeBytes: entry.sizeBytes });
    pathLengthSum += entry.path.length;

    return { kind: 'skip' };
  };

  return {
    decideEntry: (entry: ArchiveEntry): ArchiveEntryDecision<ArchiveListRefusal> =>
    {
      if (entry.kind !== 'file')
      {
        return { kind: 'skip' };
      }

      const decision = decideFile(entry);
      fileIndex += 1;

      return decision;
    },
    takeEntryBytes: (): never =>
    {
      throw new Error('The list of the files of an archive reads no entry bytes.');
    },
    finish: (): ArchiveFilePage =>
    {
      return { files: files, nextFileIndex: nextFileIndex };
    },
  };
};

export const listArchiveFiles = (params: {
  source: Readable;
  signal: AbortSignal;
  firstFileIndex: number;
  maxFileCount: number;
  maxPathLengthSum: number;
  maxPathLength: number;
}): Promise<ArchiveWalkResult<ArchiveFilePage, ArchiveListRefusal>> =>
{
  return walkArchive({
    source: params.source,
    limits: STORED_ARCHIVE_READ_LIMITS,
    compression: 'gzip',
    signal: params.signal,
    visitor: buildFileListVisitor({
      firstFileIndex: params.firstFileIndex,
      maxFileCount: params.maxFileCount,
      maxPathLengthSum: params.maxPathLengthSum,
      maxPathLength: params.maxPathLength,
    }),
  });
};

const buildFileReadVisitor = (path: string, maxBytes: number): ArchiveVisitor<ArchiveFileRead, never> =>
{
  let fileRead: ArchiveFileRead = { kind: 'missing' };

  return {
    decideEntry: (entry: ArchiveEntry): ArchiveEntryDecision<never> =>
    {
      if (entry.kind !== 'file' || entry.path !== path)
      {
        return { kind: 'skip' };
      }

      if (entry.sizeBytes > maxBytes)
      {
        fileRead = { kind: 'too-large', sizeBytes: entry.sizeBytes };

        return { kind: 'stop' };
      }

      return { kind: 'read' };
    },
    takeEntryBytes: (_: ArchiveEntry, bytes: Buffer): 'stop' =>
    {
      fileRead = { kind: 'found', bytes: bytes };

      return 'stop';
    },
    finish: (): ArchiveFileRead =>
    {
      return fileRead;
    },
  };
};

export const readArchiveFile = (params: {
  source: Readable;
  signal: AbortSignal;
  path: string;
  maxBytes: number;
}): Promise<ArchiveWalkResult<ArchiveFileRead, never>> =>
{
  return walkArchive({
    source: params.source,
    limits: STORED_ARCHIVE_READ_LIMITS,
    compression: 'gzip',
    signal: params.signal,
    visitor: buildFileReadVisitor(params.path, params.maxBytes),
  });
};
