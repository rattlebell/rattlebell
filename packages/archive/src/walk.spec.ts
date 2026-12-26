import { randomBytes } from 'node:crypto';
import { getEventListeners } from 'node:events';
import { Readable } from 'node:stream';
import { gunzipSync, gzipSync, zstdCompressSync } from 'node:zlib';

import { afterEach, describe, expect, it } from 'vitest';

import {
  buildCountingSource,
  buildFixtureEntryBlocks,
  buildGzipTarball,
  buildPaxBlock,
  buildRawGzipTarball,
  buildToolchainTarball,
  removeTemporaryFolders,
} from './archive.fixtures.ts';
import type { ArchiveEntry } from './rules.ts';
import type { ArchiveEntryDecision, ArchiveVisitor, ArchiveWalkLimits } from './walk.ts';
import { walkArchive } from './walk.ts';

afterEach(async () =>
{
  await removeTemporaryFolders();
});

const ROOMY_LIMITS: ArchiveWalkLimits = {
  compressedMaxBytes: 1024 * 1024,
  decompressedMaxBytes: 8 * 1024 * 1024,
};

type WalkRecord = {
  entries: ArchiveEntry[];
  texts: Record<string, string>;
};

const buildRecordingVisitor = (params: {
  decideEntry: (entry: ArchiveEntry) => ArchiveEntryDecision<string>;
  answerTakenBytes: 'continue' | 'stop';
}): ArchiveVisitor<WalkRecord, string> =>
{
  const record: WalkRecord = { entries: [], texts: {} };

  return {
    decideEntry: (entry: ArchiveEntry): ArchiveEntryDecision<string> =>
    {
      record.entries.push(entry);

      return params.decideEntry(entry);
    },
    takeEntryBytes: (entry: ArchiveEntry, bytes: Buffer): 'continue' | 'stop' =>
    {
      record.texts[entry.path] = bytes.toString('utf8');

      return params.answerTakenBytes;
    },
    finish: (): WalkRecord =>
    {
      return record;
    },
  };
};

const buildSkippingVisitor = (): ArchiveVisitor<WalkRecord, string> =>
{
  return buildRecordingVisitor({
    decideEntry: (): ArchiveEntryDecision<string> =>
    {
      return { kind: 'skip' };
    },
    answerTakenBytes: 'continue',
  });
};

const buildDemoTarball = (): Promise<Buffer> =>
{
  return buildGzipTarball({
    files: { 'rattlebell.json': '{}', 'src/lib.rt': 'fn main() {}', 'README.md': '# Demo' },
    entryPaths: ['rattlebell.json', 'link.rt', 'README.md', 'src'],
    symlinks: { 'link.rt': 'src/lib.rt' },
  });
};

describe('walkArchive', () =>
{
  it('visits each entry in the order of the archive with its kind and size', async () =>
  {
    const tarball = await buildDemoTarball();

    const walked = await walkArchive({
      source: Readable.from([tarball]),
      limits: ROOMY_LIMITS,
      compression: 'gzip',
      visitor: buildSkippingVisitor(),
    });

    expect(walked.success ? walked.value.entries : walked.failure).toEqual([
      { path: 'rattlebell.json', kind: 'file', sizeBytes: 2, isExecutable: false },
      { path: 'link.rt', kind: 'link', sizeBytes: 0, isExecutable: true },
      { path: 'README.md', kind: 'file', sizeBytes: 6, isExecutable: false },
      { path: 'src/', kind: 'directory', sizeBytes: 0, isExecutable: true },
      { path: 'src/lib.rt', kind: 'file', sizeBytes: 12, isExecutable: false },
    ]);
  });

  it('tells a link to its own folder, with its target, from every other link', async () =>
  {
    const walked = await walkArchive({
      source: Readable.from([
        buildToolchainTarball([
          { path: 'std/core.rts', type: 'SymbolicLink', mode: 0o777, body: 'core.rto' },
          { path: 'core', type: 'SymbolicLink', mode: 0o777, body: 'core.rto' },
          { path: 'std/up', type: 'SymbolicLink', mode: 0o777, body: '../core.rto' },
          { path: 'std/root', type: 'SymbolicLink', mode: 0o777, body: '/etc/passwd' },
        ]),
      ]),
      limits: ROOMY_LIMITS,
      compression: 'gzip',
      visitor: buildSkippingVisitor(),
    });

    expect(walked.success ? walked.value.entries : walked.failure).toEqual([
      { path: 'std/core.rts', kind: 'sibling-link', sizeBytes: 0, isExecutable: true, targetPath: 'std/core.rto' },
      { path: 'core', kind: 'sibling-link', sizeBytes: 0, isExecutable: true, targetPath: 'core.rto' },
      { path: 'std/up', kind: 'link', sizeBytes: 0, isExecutable: true },
      { path: 'std/root', kind: 'link', sizeBytes: 0, isExecutable: true },
    ]);
  });

  it('reads isExecutable from any execute bit of the header mode', async () =>
  {
    const walked = await walkArchive({
      source: Readable.from([
        buildToolchainTarball([
          { path: 'build/rattle', type: 'File', mode: 0o700, body: 'x' },
          { path: 'other', type: 'File', mode: 0o601, body: 'x' },
          { path: 'LICENSE', type: 'File', mode: 0o666, body: 'x' },
        ]),
      ]),
      limits: ROOMY_LIMITS,
      compression: 'gzip',
      visitor: buildSkippingVisitor(),
    });

    expect(walked.success ? walked.value.entries.map((entry) => entry.isExecutable) : walked.failure).toEqual([
      true,
      true,
      false,
    ]);
  });

  it('hands exactly the bytes of each read entry to takeEntryBytes', async () =>
  {
    const tarball = await buildDemoTarball();

    const walked = await walkArchive({
      source: Readable.from([tarball]),
      limits: ROOMY_LIMITS,
      compression: 'gzip',
      visitor: buildRecordingVisitor({
        decideEntry: (entry: ArchiveEntry): ArchiveEntryDecision<string> =>
        {
          return entry.kind === 'file' ? { kind: 'read' } : { kind: 'skip' };
        },
        answerTakenBytes: 'continue',
      }),
    });

    expect(walked.success ? walked.value.texts : walked.failure).toEqual({
      'rattlebell.json': '{}',
      'src/lib.rt': 'fn main() {}',
      'README.md': '# Demo',
    });
  });

  it('ends with success at a stop decision and visits no entry after it', async () =>
  {
    const tarball = await buildDemoTarball();

    const walked = await walkArchive({
      source: Readable.from([tarball]),
      limits: ROOMY_LIMITS,
      compression: 'gzip',
      visitor: buildRecordingVisitor({
        decideEntry: (entry: ArchiveEntry): ArchiveEntryDecision<string> =>
        {
          return entry.kind === 'directory' ? { kind: 'stop' } : { kind: 'skip' };
        },
        answerTakenBytes: 'continue',
      }),
    });

    expect(walked.success ? walked.value.entries.map((entry) => entry.path) : walked.failure).toEqual([
      'rattlebell.json',
      'link.rt',
      'README.md',
      'src/',
    ]);
  });

  it('ends with success when takeEntryBytes answers stop and visits no entry after it', async () =>
  {
    const tarball = await buildDemoTarball();

    const walked = await walkArchive({
      source: Readable.from([tarball]),
      limits: ROOMY_LIMITS,
      compression: 'gzip',
      visitor: buildRecordingVisitor({
        decideEntry: (): ArchiveEntryDecision<string> =>
        {
          return { kind: 'read' };
        },
        answerTakenBytes: 'stop',
      }),
    });

    expect(walked.success ? walked.value : walked.failure).toEqual({
      entries: [{ path: 'rattlebell.json', kind: 'file', sizeBytes: 2, isExecutable: false }],
      texts: { 'rattlebell.json': '{}' },
    });
  });

  it('fails refused with the refusal of the visitor', async () =>
  {
    const tarball = await buildDemoTarball();

    const walked = await walkArchive({
      source: Readable.from([tarball]),
      limits: ROOMY_LIMITS,
      compression: 'gzip',
      visitor: buildRecordingVisitor({
        decideEntry: (entry: ArchiveEntry): ArchiveEntryDecision<string> =>
        {
          return entry.kind === 'link' ? { kind: 'refuse', refusal: 'no links' } : { kind: 'skip' };
        },
        answerTakenBytes: 'continue',
      }),
    });

    expect(walked.success ? null : walked.failure).toEqual({ reason: 'refused', refusal: 'no links' });
  });

  it('fails compressed-too-large and pulls little more than the bound from the source', async () =>
  {
    const tarball = await buildGzipTarball({
      files: { 'noise.rt': randomBytes(256 * 1024).toString('base64') },
      entryPaths: ['noise.rt'],
    });
    const counting = buildCountingSource(tarball, 4096);
    const limits: ArchiveWalkLimits = { compressedMaxBytes: 32 * 1024, decompressedMaxBytes: 1024 * 1024 };

    const walked = await walkArchive({
      source: counting.source,
      limits: limits,
      compression: 'gzip',
      visitor: buildSkippingVisitor(),
    });

    expect(walked.success ? null : walked.failure).toEqual({ reason: 'compressed-too-large' });
    expect(counting.getPulledByteCount()).toBeLessThan(limits.compressedMaxBytes * 2);
    expect(counting.getPulledByteCount()).toBeLessThan(tarball.length / 4);
  });

  it('fails decompressed-too-large for a file that inflates past the bound', async () =>
  {
    const tarball = await buildGzipTarball({
      files: { 'repeated.rt': 'a'.repeat(4 * 1024 * 1024) },
      entryPaths: ['repeated.rt'],
    });
    const limits: ArchiveWalkLimits = { compressedMaxBytes: 1024 * 1024, decompressedMaxBytes: 256 * 1024 };

    const walked = await walkArchive({
      source: Readable.from([tarball]),
      limits: limits,
      compression: 'gzip',
      visitor: buildSkippingVisitor(),
    });

    expect(walked.success ? null : walked.failure).toEqual({ reason: 'decompressed-too-large' });
  });

  it('stops at the end-of-archive marker without inflating a gzip bomb of zeros behind it', async () =>
  {
    const tarball = await buildDemoTarball();
    // Gunzip reads concatenated members as one stream: 64 members of 1 MiB of zeros inflate to 64 MiB behind the
    // archive, far past the decompressed bound.
    const zeroMember = gzipSync(Buffer.alloc(1024 * 1024));
    const bomb = Buffer.concat([tarball, ...Array.from({ length: 64 }, () => zeroMember)]);
    const limits: ArchiveWalkLimits = { compressedMaxBytes: 1024 * 1024, decompressedMaxBytes: 1024 * 1024 };

    const walked = await walkArchive({
      source: Readable.from([bomb]),
      limits: limits,
      compression: 'gzip',
      visitor: buildSkippingVisitor(),
    });

    expect(walked.success ? walked.value.entries.length : walked.failure).toBe(5);
  });

  it('fails unreadable for bytes that are no gzip', async () =>
  {
    const walked = await walkArchive({
      source: Readable.from([Buffer.from('plain text, no gzip')]),
      limits: ROOMY_LIMITS,
      compression: 'gzip',
      visitor: buildSkippingVisitor(),
    });

    expect(walked.success ? null : walked.failure.reason).toBe('unreadable');
  });

  it('fails unreadable for a tar cut off inside an entry', async () =>
  {
    const tar = gunzipSync(await buildDemoTarball());
    const cutTarball = gzipSync(tar.subarray(0, 700));

    const walked = await walkArchive({
      source: Readable.from([cutTarball]),
      limits: ROOMY_LIMITS,
      compression: 'gzip',
      visitor: buildSkippingVisitor(),
    });

    expect(walked.success ? null : walked.failure.reason).toBe('unreadable');
  });

  it('fails unreadable for a tar compressed with gzip twice, which the parser would inflate past the bound', async () =>
  {
    const twiceCompressed = gzipSync(await buildDemoTarball());

    const walked = await walkArchive({
      source: Readable.from([twiceCompressed]),
      limits: ROOMY_LIMITS,
      compression: 'gzip',
      visitor: buildSkippingVisitor(),
    });

    expect(walked.success ? null : walked.failure).toEqual({
      reason: 'unreadable',
      cause: 'the tar inside the compression is compressed with gzip again',
    });
  });

  it('fails unreadable for a tar compressed with zstd inside the gzip, which the parser would inflate', async () =>
  {
    const zstdInGzip = gzipSync(zstdCompressSync(gunzipSync(await buildDemoTarball())));

    const walked = await walkArchive({
      source: Readable.from([zstdInGzip]),
      limits: ROOMY_LIMITS,
      compression: 'gzip',
      visitor: buildSkippingVisitor(),
    });

    expect(walked.success ? null : walked.failure.reason).toBe('unreadable');
  });

  it('fails unreadable for a file whose global pax size differs from its local pax size, before its bytes are read', async () =>
  {
    const tarball = buildRawGzipTarball({
      blocks: [
        buildPaxBlock({ fields: { size: 1 }, isGlobal: true }),
        buildPaxBlock({ fields: { size: 64 * 1024 }, isGlobal: false }),
        ...buildFixtureEntryBlocks({ path: 'big.md', type: 'File', mode: 0o644, body: 'a'.repeat(64 * 1024) }),
      ],
    });

    const walked = await walkArchive({
      source: Readable.from([tarball]),
      limits: ROOMY_LIMITS,
      compression: 'gzip',
      visitor: buildRecordingVisitor({
        decideEntry: (): ArchiveEntryDecision<string> =>
        {
          return { kind: 'read' };
        },
        answerTakenBytes: 'continue',
      }),
    });

    expect(walked.success ? null : walked.failure.reason).toBe('unreadable');
  });

  it('fails unreadable for a pax size that is no whole number of bytes', async () =>
  {
    const tarball = buildRawGzipTarball({
      blocks: [
        buildPaxBlock({ fields: { size: 1.5 }, isGlobal: false }),
        ...buildFixtureEntryBlocks({ path: 'a.md', type: 'File', mode: 0o644, body: 'a' }),
      ],
    });

    const walked = await walkArchive({
      source: Readable.from([tarball]),
      limits: ROOMY_LIMITS,
      compression: 'gzip',
      visitor: buildSkippingVisitor(),
    });

    expect(walked.success ? null : walked.failure.reason).toBe('unreadable');
  });

  it('fails unreadable for a file with the link target of a global pax header', async () =>
  {
    const tarball = buildRawGzipTarball({
      blocks: [
        buildPaxBlock({ fields: { linkpath: 'src' }, isGlobal: true }),
        ...buildFixtureEntryBlocks({ path: 'src/lib.rt', type: 'File', mode: 0o644, body: 'fn main() {}' }),
      ],
    });

    const walked = await walkArchive({
      source: Readable.from([tarball]),
      limits: ROOMY_LIMITS,
      compression: 'gzip',
      visitor: buildSkippingVisitor(),
    });

    expect(walked.success ? null : walked.failure).toEqual({
      reason: 'unreadable',
      cause: 'an entry that is no link declares a link target',
    });
  });

  it('fails source-failed for a source that errors midway', async () =>
  {
    const tarball = await buildDemoTarball();
    let pushed = false;
    const source = new Readable({
      read(): void
      {
        if (pushed)
        {
          this.destroy(new Error('connection reset'));

          return;
        }

        pushed = true;
        this.push(tarball.subarray(0, 16));
      },
    });

    const walked = await walkArchive({
      source: source,
      limits: ROOMY_LIMITS,
      compression: 'gzip',
      visitor: buildSkippingVisitor(),
    });

    expect(walked.success ? null : walked.failure).toEqual({ reason: 'source-failed', cause: 'connection reset' });
  });

  it('fails source-failed for a source destroyed without an error before its end', async () =>
  {
    const tarball = await buildDemoTarball();
    let pushed = false;
    const source = new Readable({
      read(): void
      {
        if (pushed)
        {
          this.destroy();

          return;
        }

        pushed = true;
        this.push(tarball.subarray(0, 16));
      },
    });

    const walked = await walkArchive({
      source: source,
      limits: ROOMY_LIMITS,
      compression: 'gzip',
      visitor: buildSkippingVisitor(),
    });

    expect(walked.success ? null : walked.failure).toEqual({
      reason: 'source-failed',
      cause: 'the source closed before its end',
    });
  });

  it('fails aborted for a signal aborted before the start and pulls nothing', async () =>
  {
    const tarball = await buildDemoTarball();
    const counting = buildCountingSource(tarball, 4096);

    const walked = await walkArchive({
      source: counting.source,
      limits: ROOMY_LIMITS,
      compression: 'gzip',
      signal: AbortSignal.abort(),
      visitor: buildSkippingVisitor(),
    });

    expect(walked.success ? null : walked.failure).toEqual({ reason: 'aborted' });
    expect(counting.getPulledByteCount()).toBe(0);
    expect(counting.source.destroyed).toBe(true);
  });

  it('fails aborted for a stalled source once the signal aborts, and removes its abort listener', async () =>
  {
    const tarball = await buildDemoTarball();
    let pushed = false;
    const stalledSource = new Readable({
      read(): void
      {
        if (!pushed)
        {
          pushed = true;
          this.push(tarball.subarray(0, 16));
        }
      },
    });
    const controller = new AbortController();
    setTimeout(() =>
    {
      controller.abort();
    }, 20);

    const walked = await walkArchive({
      source: stalledSource,
      limits: ROOMY_LIMITS,
      compression: 'gzip',
      signal: controller.signal,
      visitor: buildSkippingVisitor(),
    });

    expect(walked.success ? null : walked.failure).toEqual({ reason: 'aborted' });
    expect(stalledSource.destroyed).toBe(true);
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
  });

  it('removes its abort listener once the walk succeeded', async () =>
  {
    const tarball = await buildDemoTarball();
    const controller = new AbortController();

    const walked = await walkArchive({
      source: Readable.from([tarball]),
      limits: ROOMY_LIMITS,
      compression: 'gzip',
      signal: controller.signal,
      visitor: buildSkippingVisitor(),
    });

    expect(walked.success).toBe(true);
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
  });
});

describe('walkArchive of a tar compressed with zstd', () =>
{
  const buildDemoZstdTarball = async (): Promise<Buffer> =>
  {
    return zstdCompressSync(gunzipSync(await buildDemoTarball()));
  };

  it('walks every entry of the tar', async () =>
  {
    const walked = await walkArchive({
      source: Readable.from([await buildDemoZstdTarball()]),
      limits: ROOMY_LIMITS,
      compression: 'zstd',
      visitor: buildSkippingVisitor(),
    });

    expect(walked.success ? walked.value.entries.length : walked.failure).toBe(5);
  });

  it('stops at the end-of-archive marker without inflating a zstd bomb of zeros behind it', async () =>
  {
    // zstd reads concatenated frames as one stream, as gunzip reads members.
    const zeroFrame = zstdCompressSync(Buffer.alloc(1024 * 1024));
    const bomb = Buffer.concat([await buildDemoZstdTarball(), ...Array.from({ length: 64 }, () => zeroFrame)]);
    const limits: ArchiveWalkLimits = { compressedMaxBytes: 1024 * 1024, decompressedMaxBytes: 1024 * 1024 };

    const walked = await walkArchive({
      source: Readable.from([bomb]),
      limits: limits,
      compression: 'zstd',
      visitor: buildSkippingVisitor(),
    });

    expect(walked.success ? walked.value.entries.length : walked.failure).toBe(5);
  });

  it('fails unreadable for a gzip tar', async () =>
  {
    const walked = await walkArchive({
      source: Readable.from([await buildDemoTarball()]),
      limits: ROOMY_LIMITS,
      compression: 'zstd',
      visitor: buildSkippingVisitor(),
    });

    expect(walked.success ? null : walked.failure.reason).toBe('unreadable');
  });

  it('fails unreadable for a tar compressed with zstd twice, which the parser would inflate', async () =>
  {
    const twiceCompressed = zstdCompressSync(await buildDemoZstdTarball());

    const walked = await walkArchive({
      source: Readable.from([twiceCompressed]),
      limits: ROOMY_LIMITS,
      compression: 'zstd',
      visitor: buildSkippingVisitor(),
    });

    expect(walked.success ? null : walked.failure.reason).toBe('unreadable');
  });
});
