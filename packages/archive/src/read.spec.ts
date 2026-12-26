import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';

import { afterEach, describe, expect, it } from 'vitest';

import { ARCHIVE_COMPRESSED_MAX_BYTES } from '@rattlebell/contract/limits';

import {
  buildCountingSource,
  buildFixtureEntryBlocks,
  buildGzipTarball,
  buildPaxBlock,
  buildRawGzipTarball,
  removeTemporaryFolders,
} from './archive.fixtures.ts';
import { ARCHIVE_DECOMPRESSED_MAX_BYTES } from './inspect.ts';
import type { ArchiveFilePage, ArchiveListRefusal } from './read.ts';
import { listArchiveFiles, readArchiveFile, STORED_ARCHIVE_READ_LIMITS } from './read.ts';
import type { ArchiveWalkResult } from './walk.ts';

afterEach(async () =>
{
  await removeTemporaryFolders();
});

// The files in the order of the archive: rattlebell.json, src/a.rt, src/b.rt, README.md, docs/guide.md, with the
// folder docs/ between rattlebell.json and src/a.rt. Path lengths: 15, 8, 8, 9, 13.
const buildDemoTarball = (): Promise<Buffer> =>
{
  return buildGzipTarball({
    files: {
      'rattlebell.json': '{}',
      'src/a.rt': 'a',
      'src/b.rt': 'bb',
      'README.md': '# Demo',
      'docs/guide.md': '# How',
    },
    entryPaths: ['rattlebell.json', 'docs', 'src/a.rt', 'src/b.rt', 'README.md'],
  });
};

// A large file that gzip barely shrinks, so a walk that stops before it pulls far fewer bytes than the archive holds.
const buildNoiseText = (): string =>
{
  return randomBytes(1024 * 1024).toString('base64');
};

const buildOpenSignal = (): AbortSignal =>
{
  return new AbortController().signal;
};

const listDemoFiles = async (params: {
  firstFileIndex: number;
  maxFileCount: number;
  maxPathLengthSum: number;
  maxPathLength: number;
}): Promise<ArchiveWalkResult<ArchiveFilePage, ArchiveListRefusal>> =>
{
  const tarball = await buildDemoTarball();

  return listArchiveFiles({
    source: Readable.from([tarball]),
    signal: buildOpenSignal(),
    firstFileIndex: params.firstFileIndex,
    maxFileCount: params.maxFileCount,
    maxPathLengthSum: params.maxPathLengthSum,
    maxPathLength: params.maxPathLength,
  });
};

// Follows nextFileIndex from the first file to the last page, as a client pages through the list.
const listDemoPages = async (params: {
  maxFileCount: number;
  maxPathLengthSum: number;
}): Promise<{ paths: string[]; nextFileIndex: number | null; }[]> =>
{
  const pages: { paths: string[]; nextFileIndex: number | null; }[] = [];
  let firstFileIndex: number | null = 0;

  while (firstFileIndex !== null)
  {
    const listed = await listDemoFiles({
      firstFileIndex: firstFileIndex,
      maxFileCount: params.maxFileCount,
      maxPathLengthSum: params.maxPathLengthSum,
      maxPathLength: 100,
    });

    if (!listed.success)
    {
      throw new Error(`Listing the demo archive failed: ${listed.failure.reason}.`);
    }

    pages.push({ paths: listed.value.files.map((file) => file.path), nextFileIndex: listed.value.nextFileIndex });
    firstFileIndex = listed.value.nextFileIndex;
  }

  return pages;
};

describe('STORED_ARCHIVE_READ_LIMITS', () =>
{
  it('reads at least every archive the admission allows', () =>
  {
    expect(STORED_ARCHIVE_READ_LIMITS.compressedMaxBytes).toBeGreaterThanOrEqual(ARCHIVE_COMPRESSED_MAX_BYTES);
    expect(STORED_ARCHIVE_READ_LIMITS.decompressedMaxBytes).toBeGreaterThanOrEqual(ARCHIVE_DECOMPRESSED_MAX_BYTES);
  });
});

describe('listArchiveFiles', () =>
{
  it('lists the files in the order of the archive with their sizes and skips the folders', async () =>
  {
    const listed = await listDemoFiles({
      firstFileIndex: 0,
      maxFileCount: 100,
      maxPathLengthSum: 10_000,
      maxPathLength: 100,
    });

    expect(listed.success ? listed.value : listed.failure).toEqual({
      files: [
        { path: 'rattlebell.json', sizeBytes: 2 },
        { path: 'src/a.rt', sizeBytes: 1 },
        { path: 'src/b.rt', sizeBytes: 2 },
        { path: 'README.md', sizeBytes: 6 },
        { path: 'docs/guide.md', sizeBytes: 5 },
      ],
      nextFileIndex: null,
    });
  });

  it('pages by the count of files, each page naming the index of the next', async () =>
  {
    const pages = await listDemoPages({ maxFileCount: 2, maxPathLengthSum: 10_000 });

    expect(pages).toEqual([
      { paths: ['rattlebell.json', 'src/a.rt'], nextFileIndex: 2 },
      { paths: ['src/b.rt', 'README.md'], nextFileIndex: 4 },
      { paths: ['docs/guide.md'], nextFileIndex: null },
    ]);
  });

  it('ends a page before the file whose path would pass the sum of the path lengths', async () =>
  {
    const pages = await listDemoPages({ maxFileCount: 100, maxPathLengthSum: 31 });

    expect(pages).toEqual([
      { paths: ['rattlebell.json', 'src/a.rt', 'src/b.rt'], nextFileIndex: 3 },
      { paths: ['README.md', 'docs/guide.md'], nextFileIndex: null },
    ]);
  });

  it('holds one file in a page even when its path alone passes the sum of the path lengths', async () =>
  {
    const pages = await listDemoPages({ maxFileCount: 100, maxPathLengthSum: 1 });

    expect(pages).toEqual([
      { paths: ['rattlebell.json'], nextFileIndex: 1 },
      { paths: ['src/a.rt'], nextFileIndex: 2 },
      { paths: ['src/b.rt'], nextFileIndex: 3 },
      { paths: ['README.md'], nextFileIndex: 4 },
      { paths: ['docs/guide.md'], nextFileIndex: null },
    ]);
  });

  it.each([5, 99])('answers an empty last page for a start at index %i, of 5 files', async (firstFileIndex) =>
  {
    const listed = await listDemoFiles({
      firstFileIndex: firstFileIndex,
      maxFileCount: 100,
      maxPathLengthSum: 10_000,
      maxPathLength: 100,
    });

    expect(listed.success ? listed.value : listed.failure).toEqual({ files: [], nextFileIndex: null });
  });

  it.each([0, 3])('refuses a path past the longest path allowed for a start at index %i', async (firstFileIndex) =>
  {
    const listed = await listDemoFiles({
      firstFileIndex: firstFileIndex,
      maxFileCount: 100,
      maxPathLengthSum: 10_000,
      maxPathLength: 14,
    });

    expect(listed.success ? listed.value : listed.failure).toEqual({
      reason: 'refused',
      refusal: { reason: 'path-too-long', pathLength: 15 },
    });
  });

  it('ends at an aborted signal for a source that never ends', async () =>
  {
    const stalledSource = new Readable({
      read(): void
      {
        // Pushes nothing and never ends, as a store that stopped answering.
      },
    });

    const listed = await listArchiveFiles({
      source: stalledSource,
      signal: AbortSignal.timeout(20),
      firstFileIndex: 0,
      maxFileCount: 100,
      maxPathLengthSum: 10_000,
      maxPathLength: 100,
    });

    expect(listed.success ? listed.value : listed.failure).toEqual({ reason: 'aborted' });
  });
});

describe('readArchiveFile', () =>
{
  it('answers the bytes of the file with the path', async () =>
  {
    const tarball = await buildDemoTarball();

    const read = await readArchiveFile({
      source: Readable.from([tarball]),
      signal: buildOpenSignal(),
      path: 'src/b.rt',
      maxBytes: 100,
    });

    expect(read.success ? read.value : read.failure).toEqual({ kind: 'found', bytes: Buffer.from('bb') });
  });

  it.each(['src/c.rt', './src/a.rt', 'SRC/A.RT', 'docs', 'docs/'])('answers missing for the path %s', async (path) =>
  {
    const tarball = await buildDemoTarball();

    const read = await readArchiveFile({
      source: Readable.from([tarball]),
      signal: buildOpenSignal(),
      path: path,
      maxBytes: 100,
    });

    expect(read.success ? read.value : read.failure).toEqual({ kind: 'missing' });
  });

  it('answers too-large for a file past the most bytes allowed', async () =>
  {
    const tarball = await buildDemoTarball();

    const read = await readArchiveFile({
      source: Readable.from([tarball]),
      signal: buildOpenSignal(),
      path: 'README.md',
      maxBytes: 5,
    });

    expect(read.success ? read.value : read.failure).toEqual({ kind: 'too-large', sizeBytes: 6 });
  });

  it('answers too-large from the header without pulling the bytes of the file', async () =>
  {
    const noise = buildNoiseText();
    const tarball = await buildGzipTarball({
      files: { 'noise.rt': noise, 'rattlebell.json': '{}' },
      entryPaths: ['noise.rt', 'rattlebell.json'],
    });
    const counting = buildCountingSource(tarball, 16 * 1024);

    const read = await readArchiveFile({
      source: counting.source,
      signal: buildOpenSignal(),
      path: 'noise.rt',
      maxBytes: 1024,
    });

    expect(read.success ? read.value : read.failure).toEqual({ kind: 'too-large', sizeBytes: noise.length });
    expect(counting.getPulledByteCount()).toBeLessThan(tarball.length / 4);
  });

  it('stops at the file it found without pulling the bytes behind it', async () =>
  {
    const tarball = await buildGzipTarball({
      files: { 'rattlebell.json': '{}', 'noise.rt': buildNoiseText() },
      entryPaths: ['rattlebell.json', 'noise.rt'],
    });
    const counting = buildCountingSource(tarball, 16 * 1024);

    const read = await readArchiveFile({
      source: counting.source,
      signal: buildOpenSignal(),
      path: 'rattlebell.json',
      maxBytes: 100,
    });

    expect(read.success ? read.value : read.failure).toEqual({ kind: 'found', bytes: Buffer.from('{}') });
    expect(counting.getPulledByteCount()).toBeLessThan(tarball.length / 4);
  });

  it('answers the file it found unharmed by a source that fails after it', async () =>
  {
    const tarball = await buildGzipTarball({
      files: { 'rattlebell.json': '{}', 'noise.rt': buildNoiseText() },
      entryPaths: ['rattlebell.json', 'noise.rt'],
    });
    let pulledChunkCount = 0;
    const failingSource = new Readable({
      read(): void
      {
        pulledChunkCount += 1;

        if (pulledChunkCount > 8)
        {
          this.destroy(new Error('connection reset'));

          return;
        }

        this.push(tarball.subarray((pulledChunkCount - 1) * 16 * 1024, pulledChunkCount * 16 * 1024));
      },
      // Fails the destroy of the walk too, so the error arrives after the read settled.
      destroy(_: Error | null, callback: (error: Error | null) => void): void
      {
        callback(new Error('connection reset on close'));
      },
    });

    const read = await readArchiveFile({
      source: failingSource,
      signal: buildOpenSignal(),
      path: 'rattlebell.json',
      maxBytes: 100,
    });

    expect(read.success ? read.value : read.failure).toEqual({ kind: 'found', bytes: Buffer.from('{}') });
    expect(failingSource.destroyed).toBe(true);
  });

  it('answers unreadable, not the bytes, for a file whose global pax size is smaller than its local pax size', async () =>
  {
    const tarball = buildRawGzipTarball({
      blocks: [
        buildPaxBlock({ fields: { size: 1 }, isGlobal: true }),
        buildPaxBlock({ fields: { size: 64 * 1024 }, isGlobal: false }),
        ...buildFixtureEntryBlocks({ path: 'big.md', type: 'File', mode: 0o644, body: 'a'.repeat(64 * 1024) }),
      ],
    });

    const read = await readArchiveFile({
      source: Readable.from([tarball]),
      signal: buildOpenSignal(),
      path: 'big.md',
      maxBytes: 1024,
    });

    expect(read.success ? read.value.kind : read.failure.reason).toBe('unreadable');
  });
});
