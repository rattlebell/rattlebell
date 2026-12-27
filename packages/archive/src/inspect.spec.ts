import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { gzipSync } from 'node:zlib';

import { create } from 'tar';
import { afterEach, describe, expect, it } from 'vitest';

import { ARCHIVE_COMPRESSED_MAX_BYTES } from '@rattlebell/contract/limits';

import {
  buildCountingSource,
  buildFixtureEntryBlocks,
  buildGzipTarball,
  buildPaxBlock,
  buildRawGzipTarball,
  buildZstdArchive,
  compilerBuildFixtureEntries,
  compilerProofKitFixtureEntries,
  createTemporaryFolder,
  PACKAGE_MANIFEST,
  refusedReadmes,
  removeTemporaryFolders,
  sumFixtureFileBodyBytes,
  writeFolderFiles,
} from './archive.fixtures.ts';
import { compilerArchiveRules } from './compiler-archive-rules.ts';
import { drainArchiveStream, inspectArchive, readArchiveEntries } from './inspect.ts';
import { computeIntegrity } from './integrity.ts';
import { packPackageFolder } from './pack.ts';
import type { ArchiveRules } from './rules.ts';
import { packageArchiveRules } from './rules.ts';

const MEBIBYTE_BYTE_COUNT = 1024 * 1024;

// The rules of a package with a compressed limit of 1 MiB, so a spec passes it with few bytes.
const smallArchiveRules: ArchiveRules = {
  ...packageArchiveRules,
  limits: { ...packageArchiveRules.limits, compressedMaxBytes: MEBIBYTE_BYTE_COUNT },
};

const acceptChunk = (): Promise<{ success: true; value: null; }> =>
{
  return Promise.resolve({ success: true, value: null });
};

afterEach(async () =>
{
  await removeTemporaryFolders();
});

const buildManifestFiles = (extraFiles: Record<string, string>): Record<string, string> =>
{
  return { 'rattlebell.json': JSON.stringify(PACKAGE_MANIFEST), 'src/lib.rt': 'fn main() {}', ...extraFiles };
};

describe('inspectArchive', () =>
{
  it.each([
    {
      name: 'a manifest without path dependency',
      manifestText: JSON.stringify(PACKAGE_MANIFEST),
      packedManifestText: JSON.stringify(PACKAGE_MANIFEST),
      dependencies: {},
    },
    {
      name: 'a path dependency that names a range',
      manifestText: JSON.stringify({
        ...PACKAGE_MANIFEST,
        dependencies: { acme__other: { path: '../other', version: '^1.2.0' } },
      }),
      packedManifestText: `${
        JSON.stringify({ ...PACKAGE_MANIFEST, dependencies: { acme__other: '^1.2.0' } }, null, 2)
      }\n`,
      dependencies: { acme__other: '^1.2.0' },
    },
  ])('reads what packPackageFolder produced from $name', async (testCase) =>
  {
    const folderPath = await createTemporaryFolder();
    await writeFolderFiles(
      folderPath,
      buildManifestFiles({ 'rattlebell.json': testCase.manifestText, 'README.md': '# Demo' }),
    );
    const packed = await packPackageFolder(folderPath);
    expect(packed.success).toBe(true);

    if (!packed.success)
    {
      return;
    }

    const report = await inspectArchive(Readable.from([Buffer.from(packed.value.bytes)]));

    expect(report).toEqual({
      success: true,
      value: {
        manifest: packed.value.manifest,
        integrity: packed.value.integrity,
      },
    });
    expect(report.success ? report.value.manifest.dependencies : null).toEqual(testCase.dependencies);
    expect(await fs.readFile(path.join(folderPath, 'rattlebell.json'), 'utf8')).toBe(testCase.manifestText);
  });

  it.each([
    {
      name: 'a disallowed file',
      files: buildManifestFiles({ 'build.sh': 'rm -rf /' }),
      extra: ['build.sh'],
      code: 'archive-entry-refused',
    },
    {
      name: 'an equals sign in a path',
      files: buildManifestFiles({ 'specs/a=b.antt': 'theorem' }),
      extra: ['specs/a=b.antt'],
      code: 'archive-entry-refused',
    },
    { name: 'a ../ path', files: buildManifestFiles({}), extra: ['../escape.md'], code: 'archive-entry-refused' },
    { name: 'a path twice', files: buildManifestFiles({}), extra: ['src/lib.rt'], code: 'archive-entry-refused' },
    {
      name: 'A.md and a.md',
      files: buildManifestFiles({ 'A.md': 'a', 'a.md': 'b' }),
      extra: ['A.md', 'a.md'],
      code: 'archive-entry-refused',
    },
  ])('refuses an archive with $name', async (testCase) =>
  {
    const folderPath = await createTemporaryFolder();
    await writeFolderFiles(path.join(folderPath, 'package'), testCase.files);
    await fs.writeFile(path.join(folderPath, 'escape.md'), 'out');
    const chunks: Buffer[] = [];
    const entryPaths = ['rattlebell.json', 'src/lib.rt', ...testCase.extra];
    const stream = create(
      { gzip: true, cwd: path.join(folderPath, 'package'), portable: true, preservePaths: true },
      entryPaths,
    );

    for await (const chunk of stream)
    {
      chunks.push(Buffer.from(chunk));
    }

    const report = await inspectArchive(Readable.from([Buffer.concat(chunks)]));

    expect(report.success ? null : report.error.code).toBe(testCase.code);
  });

  it('refuses a symlink and an absolute path', async () =>
  {
    const symlinkBytes = await buildGzipTarball({
      files: buildManifestFiles({}),
      entryPaths: ['rattlebell.json', 'link.md'],
      symlinks: { 'link.md': '/etc/passwd' },
    });
    const symlinkReport = await inspectArchive(Readable.from([symlinkBytes]));
    expect(symlinkReport.success ? null : symlinkReport.error.code).toBe('archive-entry-refused');

    const folderPath = await createTemporaryFolder();
    await fs.writeFile(path.join(folderPath, 'abs.md'), 'x');
    const absoluteBytes = await buildGzipTarball({
      files: buildManifestFiles({}),
      entryPaths: ['rattlebell.json', path.join(folderPath, 'abs.md')],
    });
    const absoluteReport = await inspectArchive(Readable.from([absoluteBytes]));
    expect(absoluteReport.success ? null : absoluteReport.error.code).toBe('archive-entry-refused');
  });

  it.each([
    { name: 'no manifest', manifestText: null, code: 'invalid-manifest' },
    { name: 'a manifest that is no JSON', manifestText: '{', code: 'invalid-manifest' },
    {
      name: 'a path dependency',
      manifestText: JSON.stringify({ ...PACKAGE_MANIFEST, dependencies: { acme__other: { path: '../other' } } }),
      code: 'path-dependency-refused',
    },
    {
      name: 'a private manifest',
      manifestText: JSON.stringify({ ...PACKAGE_MANIFEST, private: true }),
      code: 'private-package-refused',
    },
  ])('answers $code for $name', async (testCase) =>
  {
    const files: Record<string, string> = { 'src/lib.rt': 'x' };

    if (testCase.manifestText !== null)
    {
      files['rattlebell.json'] = testCase.manifestText;
    }

    const bytes = await buildGzipTarball({ files: files, entryPaths: Object.keys(files) });
    const report = await inspectArchive(Readable.from([bytes]));

    expect(report.success ? null : report.error.code).toBe(testCase.code);
  });

  it.each([null, 'docs/OVERVIEW.md'])('reads an archive without a README.md whose readme is %j', async (readme) =>
  {
    const files = {
      'rattlebell.json': JSON.stringify({ ...PACKAGE_MANIFEST, readme: readme ?? undefined }),
      'docs/OVERVIEW.md': 'overview',
    };
    const bytes = await buildGzipTarball({ files: files, entryPaths: Object.keys(files) });
    const report = await inspectArchive(Readable.from([bytes]));

    expect(report.success ? report.value.manifest.readme : report.error).toBe(readme);
  });

  it.each(refusedReadmes)('answers invalid-manifest for a readme that names $name', async (refused) =>
  {
    const files = {
      'rattlebell.json': JSON.stringify({ ...PACKAGE_MANIFEST, readme: refused.readme }),
      [refused.carriedPath]: 'text',
    };
    const bytes = await buildGzipTarball({ files: files, entryPaths: Object.keys(files) });
    const report = await inspectArchive(Readable.from([bytes]));

    expect(report.success ? null : report.error).toEqual({
      code: 'invalid-manifest',
      message: `rattlebell.json of the package is invalid: ${refused.messageText}.`,
      fix: expect.stringContaining(refused.fixText) as unknown,
    });
  });

  it('stops a stream over the compressed limit well before its end', async () =>
  {
    const chunk = Buffer.alloc(1024 * 1024);
    let pulledChunkCount = 0;
    const stream = new Readable({
      read(): void
      {
        pulledChunkCount += 1;
        this.push(pulledChunkCount > 1000 ? null : chunk);
      },
    });

    const report = await inspectArchive(stream);

    expect(report.success ? null : report.error.code).toBe('archive-too-large');
    expect(pulledChunkCount * chunk.length).toBeLessThan(ARCHIVE_COMPRESSED_MAX_BYTES * 2);
  });

  it('stops at the end-of-archive marker without inflating a gzip bomb of zeros behind it', async () =>
  {
    const files = buildManifestFiles({});
    const tarball = await buildGzipTarball({ files: files, entryPaths: Object.keys(files) });
    // Gunzip reads concatenated members as one stream: 400 members of 1 MiB of zeros inflate to 400 MiB behind the
    // archive.
    const zeroMember = gzipSync(Buffer.alloc(1024 * 1024));
    const bomb = Buffer.concat([tarball, ...Array.from({ length: 400 }, () => zeroMember)]);

    const report = await inspectArchive(Readable.from([bomb]));

    expect(report.success ? null : report.error.code).toBeNull();
  }, 2000);

  it('refuses a gzip of zeros alone as no readable tar', async () =>
  {
    const zeroMember = gzipSync(Buffer.alloc(1024 * 1024));

    const report = await inspectArchive(Readable.from([zeroMember]));

    expect(report.success ? null : report.error.code).toBe('archive-entry-refused');
  });

  it('refuses bytes that are no gzip', async () =>
  {
    const report = await inspectArchive(Readable.from([Buffer.from('plain text, no gzip')]));

    expect(report.success ? null : report.error.code).toBe('archive-entry-refused');
  });

  it('answers internal for a source stream that errors midway', async () =>
  {
    let pushed = false;
    const stream = new Readable({
      read(): void
      {
        if (pushed)
        {
          this.destroy(new Error('connection reset'));

          return;
        }

        pushed = true;
        this.push(Buffer.alloc(16));
      },
    });

    const report = await inspectArchive(stream);

    expect(report.success ? null : report.error.code).toBe('internal');
  });
});

describe('drainArchiveStream', () =>
{
  it('hands every chunk to the sink in order and answers the integrity and the size of the bytes whole', async () =>
  {
    const bytes = Buffer.alloc(256 * 1024, 'k');
    const written: Buffer[] = [];

    const drained = await drainArchiveStream({
      stream: buildCountingSource(bytes, 16 * 1024).source,
      rules: packageArchiveRules,
      expectedSizeBytes: bytes.length,
      writeChunk: (chunk) =>
      {
        written.push(chunk);

        return acceptChunk();
      },
    });

    expect(drained).toEqual({
      success: true,
      value: { integrity: computeIntegrity(bytes), sizeBytes: bytes.length },
    });
    expect(Buffer.concat(written)).toEqual(bytes);
  });

  it('stops a stream past its expected size early as an integrity mismatch', async () =>
  {
    const counting = buildCountingSource(Buffer.alloc(64 * MEBIBYTE_BYTE_COUNT), 64 * 1024);

    const drained = await drainArchiveStream({
      stream: counting.source,
      rules: packageArchiveRules,
      expectedSizeBytes: MEBIBYTE_BYTE_COUNT,
      writeChunk: acceptChunk,
    });

    expect(drained.success ? null : drained.error.code).toBe('integrity-mismatch');
    expect(drained.success ? null : drained.error.message).toContain(`${MEBIBYTE_BYTE_COUNT} bytes expected`);
    expect(counting.getPulledByteCount()).toBeLessThan(2 * MEBIBYTE_BYTE_COUNT);
  });

  it('stops a stream past the compressed limit early', async () =>
  {
    const counting = buildCountingSource(Buffer.alloc(64 * MEBIBYTE_BYTE_COUNT), 64 * 1024);

    const drained = await drainArchiveStream({
      stream: counting.source,
      rules: smallArchiveRules,
      expectedSizeBytes: null,
      writeChunk: acceptChunk,
    });

    expect(drained.success ? null : drained.error.code).toBe('archive-too-large');
    expect(counting.getPulledByteCount()).toBeLessThan(2 * MEBIBYTE_BYTE_COUNT);
  });

  it('refuses an expected size above the compressed limit before it reads a byte', async () =>
  {
    const counting = buildCountingSource(Buffer.alloc(MEBIBYTE_BYTE_COUNT), 64 * 1024);

    const drained = await drainArchiveStream({
      stream: counting.source,
      rules: smallArchiveRules,
      expectedSizeBytes: MEBIBYTE_BYTE_COUNT + 1,
      writeChunk: acceptChunk,
    });

    expect(drained.success ? null : drained.error.code).toBe('archive-too-large');
    expect(counting.getPulledByteCount()).toBe(0);
  });

  it('answers the stream failure for a source that fails midway', async () =>
  {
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
        this.push(Buffer.alloc(16));
      },
    });

    const drained = await drainArchiveStream({
      stream: source,
      rules: packageArchiveRules,
      expectedSizeBytes: null,
      writeChunk: acceptChunk,
    });

    expect(drained.success ? null : drained.error).toEqual({
      code: 'internal',
      message: 'Reading the archive stream failed: connection reset.',
      fix: expect.stringContaining('Run the same command again') as unknown,
    });
  });

  it('answers the failure of the sink and reads no further', async () =>
  {
    const counting = buildCountingSource(Buffer.alloc(MEBIBYTE_BYTE_COUNT), 64 * 1024);
    const sinkFailure = { code: 'internal', message: 'The disk failed.', fix: 'Mend the disk.' } as const;

    const drained = await drainArchiveStream({
      stream: counting.source,
      rules: packageArchiveRules,
      expectedSizeBytes: null,
      writeChunk: () => Promise.resolve({ success: false, error: sinkFailure }),
    });

    expect(drained).toEqual({ success: false, error: sinkFailure });
    expect(counting.getPulledByteCount()).toBeLessThan(MEBIBYTE_BYTE_COUNT);
  });
});

describe('readArchiveEntries', () =>
{
  it('answers the bytes of the files of a proof kit in sum', async () =>
  {
    const contents = await readArchiveEntries(
      Readable.from([buildZstdArchive(compilerProofKitFixtureEntries)]),
      compilerArchiveRules['proof-kit'],
    );
    expect(contents.success ? contents.value.unpackedBytes : null).toBe(
      sumFixtureFileBodyBytes(compilerProofKitFixtureEntries),
    );
  });

  it.each([
    {
      name: 'a pax size that is no whole number of bytes',
      bytes: buildRawGzipTarball({
        blocks: [
          buildPaxBlock({ fields: { size: 1.5 }, isGlobal: false }),
          ...buildFixtureEntryBlocks({ path: 'a.md', type: 'File', mode: 0o644, body: 'a' }),
        ],
      }),
    },
    {
      name: 'a global pax size that differs from the local one',
      bytes: buildRawGzipTarball({
        blocks: [
          buildPaxBlock({ fields: { size: 1 }, isGlobal: true }),
          buildPaxBlock({ fields: { size: 64 * 1024 }, isGlobal: false }),
          ...buildFixtureEntryBlocks({ path: 'big.md', type: 'File', mode: 0o644, body: 'a'.repeat(64 * 1024) }),
        ],
      }),
    },
  ])('refuses an archive with $name as no readable tar', async (testCase) =>
  {
    const contents = await readArchiveEntries(Readable.from([testCase.bytes]), packageArchiveRules);

    expect(contents.success ? null : contents.error.code).toBe('archive-entry-refused');
  });

  it('fails refused for a toolchain that holds a symbolic link out of its folder', async () =>
  {
    const bytes = buildZstdArchive([
      ...compilerBuildFixtureEntries,
      { path: 'std/link.rts', type: 'SymbolicLink', mode: 0o777, body: '../VERSION' },
    ]);

    const contents = await readArchiveEntries(Readable.from([bytes]), compilerArchiveRules.build);

    expect(contents.success ? null : { reason: contents.reason, code: contents.error.code }).toEqual({
      reason: 'refused',
      code: 'archive-entry-refused',
    });
    expect(contents.success ? null : contents.error.message).toContain('it is neither a regular file nor a directory');
  });

  it('fails source-failed for a source stream that errors midway', async () =>
  {
    const bytes = buildZstdArchive(compilerBuildFixtureEntries);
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
        this.push(bytes.subarray(0, 16));
      },
    });

    const contents = await readArchiveEntries(source, compilerArchiveRules.build);

    expect(contents.success ? null : { reason: contents.reason, code: contents.error.code }).toEqual({
      reason: 'source-failed',
      code: 'internal',
    });
  });
});
