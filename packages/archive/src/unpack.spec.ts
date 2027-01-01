import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { gzipSync } from 'node:zlib';

import { describe, expect, it } from 'vitest';

import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { Integrity } from '@rattlebell/contract/versions';

import {
  buildFileEntries,
  buildFixtureEntryBlocks,
  buildGzipArchive,
  buildPaxBlock,
  buildRawGzipTarball,
  buildSystemArchiveLink,
  buildZstdArchive,
  buildZstdPolyglotTarball,
  compilerBuildFixtureEntries,
  compilerProofKitFixtureEntries,
  listFolderFilePaths,
  loadUnpackedArchiveLink,
  PACKAGE_FILES,
  sumFixtureFileBodyBytes,
  toSystemFileMode,
} from './archive.fixtures.ts';
import type { ArchiveFixtureEntry } from './archive.fixtures.ts';
import { compilerArchiveRules } from './compiler-archive-rules.ts';
import { writeFolderFiles } from './folder-files.ts';
import { computeIntegrity } from './integrity.ts';
import { packPackageFolder } from './pack.ts';
import type { ArchiveRules } from './rules.ts';
import { packageArchiveRules } from './rules.ts';
import { spoolVerifiedArchive, unpackArchive } from './unpack.ts';

const DISK_FULL_ERROR: BellError = {
  code: 'disk-space-insufficient',
  message: 'The disk is full.',
  fix: 'Free space.',
};

const packPackageBytes = async (): Promise<Buffer> =>
{
  const folderPath = await createTemporaryFolder();
  await writeFolderFiles(folderPath, PACKAGE_FILES);
  const packed = await packPackageFolder(folderPath);

  if (!packed.success)
  {
    throw new Error(packed.error.message);
  }

  return Buffer.from(packed.value.bytes);
};

const isPathPresent = async (folderPath: string): Promise<boolean> =>
{
  return fs.stat(folderPath).then(() => true, () => false);
};

type UnpackRun = {
  result: BellResult<null>;
  archiveFilePath: string;
  targetFolderPath: string;
};

// Unpacks into a fresh work folder, as a store does: the archive file and, unless the call names one, the target side by
// side in it.
const unpackIntoWorkFolder = async (params: {
  bytes: Buffer;
  rules: ArchiveRules;
  targetFolderPath?: string;
  expectedIntegrity?: Integrity;
  expectedSizeBytes?: number;
  validateUnpackedSize?: (unpackedBytes: number) => Promise<BellError | null>;
}): Promise<UnpackRun> =>
{
  const workFolderPath = await createTemporaryFolder();
  const archiveFilePath = path.join(workFolderPath, 'archive');
  const targetFolderPath = params.targetFolderPath ?? path.join(workFolderPath, 'deep', 'target');

  const result = await unpackArchive({
    stream: Readable.from([params.bytes]),
    archiveFilePath: archiveFilePath,
    targetFolderPath: targetFolderPath,
    expectedIntegrity: params.expectedIntegrity ?? computeIntegrity(params.bytes),
    expectedSizeBytes: params.expectedSizeBytes ?? null,
    rules: params.rules,
    validateUnpackedSize: params.validateUnpackedSize ?? (() => Promise.resolve(null)),
  });

  return { result: result, archiveFilePath: archiveFilePath, targetFolderPath: targetFolderPath };
};

describe('spoolVerifiedArchive', () =>
{
  const kitBytes = buildZstdArchive(compilerProofKitFixtureEntries);

  it('writes the bytes of the archive into its file and nothing beside it', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const archiveFilePath = path.join(folderPath, 'kit.tar.zst');

    const spooled = await spoolVerifiedArchive({
      stream: Readable.from([kitBytes]),
      archiveFilePath: archiveFilePath,
      expectedIntegrity: computeIntegrity(kitBytes),
      expectedSizeBytes: kitBytes.length,
      rules: compilerArchiveRules['proof-kit'],
    });

    expect(spooled).toEqual({ success: true, value: null });
    expect(await listFolderFilePaths(folderPath)).toEqual(['kit.tar.zst']);
    expect(await fs.readFile(archiveFilePath)).toEqual(kitBytes);
  });

  it.each([
    { case: 'other bytes', bytes: Buffer.alloc(kitBytes.length) },
    { case: 'a short archive', bytes: kitBytes.subarray(0, -1) },
    { case: 'a long archive', bytes: Buffer.concat([kitBytes, Buffer.alloc(1)]) },
  ])('answers integrity-mismatch for $case', async (testCase) =>
  {
    const spooled = await spoolVerifiedArchive({
      stream: Readable.from([testCase.bytes]),
      archiveFilePath: path.join(await createTemporaryFolder(), 'kit.tar.zst'),
      expectedIntegrity: computeIntegrity(kitBytes),
      expectedSizeBytes: kitBytes.length,
      rules: compilerArchiveRules['proof-kit'],
    });

    expect(spooled.success ? null : spooled.error.code).toBe('integrity-mismatch');
  });
});

describe('unpackArchive', () =>
{
  it('unpacks a packed archive to the same files with mode 0o644, all inside the target, from the archive file it spooled', async () =>
  {
    const bytes = await packPackageBytes();

    const run = await unpackIntoWorkFolder({ bytes: bytes, rules: packageArchiveRules });

    expect(run.result).toEqual({ success: true, value: null });
    expect(await fs.readFile(run.archiveFilePath)).toEqual(bytes);

    expect(await listFolderFilePaths(run.targetFolderPath)).toEqual(Object.keys(PACKAGE_FILES).toSorted());

    for (const [relativePath, content] of Object.entries(PACKAGE_FILES))
    {
      const filePath = path.join(run.targetFolderPath, relativePath);
      const info = await fs.stat(filePath);

      expect(await fs.readFile(filePath, 'utf8')).toBe(content);
      expect(info.mode & 0o777).toBe(toSystemFileMode(0o644));
      expect(info.mtime).toEqual(new Date('1985-10-26T08:15:00.000Z'));
    }
  });

  it('stops at the end-of-archive marker without inflating a gzip bomb of zeros behind it', async () =>
  {
    // Gunzip reads concatenated members as one stream: 400 members of 1 MiB of zeros inflate to 400 MiB behind the
    // archive, which inspect accepts as it stops at the marker.
    const zeroMember = gzipSync(Buffer.alloc(1024 * 1024));
    const bytes = Buffer.concat([await packPackageBytes(), ...Array.from({ length: 400 }, () => zeroMember)]);

    const run = await unpackIntoWorkFolder({ bytes: bytes, rules: packageArchiveRules });

    expect(run.result).toEqual({ success: true, value: null });
  }, 2000);

  it('unpacks files sharing long paths, including empty files and files that span many chunks', async () =>
  {
    const folder = 'sources/'.repeat(15);
    const large = Buffer.from('pub fn answer() -> u8 { 42 }\n'.repeat(12_000));
    const entries: ArchiveFixtureEntry[] = [
      { type: 'File', path: `${folder}first.rt`, body: 'first', mode: 0o640 },
      { type: 'File', path: `${folder}empty.rt`, body: '', mode: 0o644 },
      { type: 'File', path: `${folder}more/large.rt`, body: large, mode: 0o644 },
      { type: 'File', path: `${folder}last.rt`, body: 'last', mode: 0o644 },
    ];

    const run = await unpackIntoWorkFolder({ bytes: buildGzipArchive(entries), rules: packageArchiveRules });

    expect(run.result).toEqual({ success: true, value: null });
    for (const entry of entries)
    {
      const filePath = path.join(run.targetFolderPath, entry.path);

      expect((await fs.readFile(filePath)).equals(Buffer.from(entry.body))).toBe(true);
      expect((await fs.stat(filePath)).mode & 0o777).toBe(toSystemFileMode(entry.mode));
    }
  });

  it('keeps explicit empty folders and a folder named again after a file in it', async () =>
  {
    const bytes = buildGzipArchive([
      { type: 'Directory', path: 'docs/empty/', body: '', mode: 0o755 },
      { type: 'File', path: 'src/part/main.rt', body: 'fn main() {}', mode: 0o644 },
      { type: 'Directory', path: 'src/part/', body: '', mode: 0o755 },
    ]);

    const run = await unpackIntoWorkFolder({ bytes: bytes, rules: packageArchiveRules });

    expect(run.result).toEqual({ success: true, value: null });
    expect(await fs.readdir(path.join(run.targetFolderPath, 'docs/empty'))).toEqual([]);
    expect(await fs.readFile(path.join(run.targetFolderPath, 'src/part/main.rt'), 'utf8')).toBe('fn main() {}');
  });

  it('still unpacks into an existing tree with a file of the same name', async () =>
  {
    const target = await createTemporaryFolder();
    await writeFolderFiles(target, { 'src/main.rt': 'earlier', 'src/other.rt': 'untouched' });
    const run = await unpackIntoWorkFolder({
      targetFolderPath: target,
      bytes: buildGzipArchive(buildFileEntries({ 'src/main.rt': 'later' })),
      rules: packageArchiveRules,
    });

    expect(run.result).toEqual({ success: true, value: null });
    expect(await fs.readFile(path.join(target, 'src/main.rt'), 'utf8')).toBe('later');
    expect(await fs.readFile(path.join(target, 'src/other.rt'), 'utf8')).toBe('untouched');
  });

  it('answers integrity-mismatch and writes no entry', async () =>
  {
    const run = await unpackIntoWorkFolder({
      bytes: await packPackageBytes(),
      rules: packageArchiveRules,
      expectedIntegrity: computeIntegrity(Buffer.from('other')),
    });

    expect(run.result.success ? null : run.result.error.code).toBe('integrity-mismatch');
    expect(await isPathPresent(run.targetFolderPath)).toBe(false);
  });

  it('answers integrity-mismatch for an archive past its expected size and writes no entry', async () =>
  {
    const bytes = await packPackageBytes();

    const run = await unpackIntoWorkFolder({
      bytes: bytes,
      rules: packageArchiveRules,
      expectedSizeBytes: bytes.length - 1,
    });

    expect(run.result.success ? null : run.result.error.code).toBe('integrity-mismatch');
    expect(await isPathPresent(run.targetFolderPath)).toBe(false);
  });

  it('answers integrity-mismatch for a toolchain before it writes any byte, with the fix of a toolchain', async () =>
  {
    const run = await unpackIntoWorkFolder({
      bytes: buildZstdArchive(compilerBuildFixtureEntries),
      rules: compilerArchiveRules.build,
      expectedIntegrity: computeIntegrity(Buffer.from('other')),
    });

    expect(run.result.success ? null : run.result.error.code).toBe('integrity-mismatch');
    expect(run.result.success ? null : run.result.error.fix).toContain('does not match its integrity');
    expect(await isPathPresent(run.targetFolderPath)).toBe(false);
  });

  it.each<{ name: string; entries: ArchiveFixtureEntry[]; cause: string; }>([
    {
      name: 'a link out of its folder',
      entries: [
        ...compilerBuildFixtureEntries,
        { path: 'std/link.rts', type: 'SymbolicLink', mode: 0o777, body: '../VERSION' },
      ],
      cause: 'it is neither a regular file nor a directory',
    },
    {
      name: 'a link to a file the archive lacks',
      entries: [
        ...compilerBuildFixtureEntries,
        { path: 'std/link.rts', type: 'SymbolicLink', mode: 0o777, body: 'core.rti' },
      ],
      cause: 'it links to no file of the archive',
    },
    {
      name: 'a file of the proof kit',
      entries: [...compilerBuildFixtureEntries, { path: 'prove/x', type: 'File', mode: 0o644, body: 'x' }],
      cause: 'it stands in prove/, which the proof kit alone holds',
    },
    {
      name: 'a compiler that is not executable',
      entries: [{ path: 'rattle', type: 'File', mode: 0o644, body: 'x' }],
      cause: 'the compiler rattle is no executable file',
    },
  ])('refuses a toolchain with $name and writes nothing', async (testCase) =>
  {
    const run = await unpackIntoWorkFolder({
      bytes: buildZstdArchive(testCase.entries),
      rules: compilerArchiveRules.build,
    });

    expect(run.result.success ? null : run.result.error.code).toBe('archive-entry-refused');
    expect(run.result.success ? null : run.result.error.message).toContain(testCase.cause);
    expect(await isPathPresent(run.targetFolderPath)).toBe(false);
  });

  it('refuses a package with a refused entry and writes nothing', async () =>
  {
    const run = await unpackIntoWorkFolder({
      bytes: buildGzipArchive(buildFileEntries({ ...PACKAGE_FILES, 'build.sh': 'echo' })),
      rules: packageArchiveRules,
    });

    expect(run.result.success ? null : run.result.error.code).toBe('archive-entry-refused');
    expect(await isPathPresent(run.targetFolderPath)).toBe(false);
  });

  it('hands the bytes of the files in sum to the check of the unpacked size', async () =>
  {
    const unpackedSizes: number[] = [];

    const run = await unpackIntoWorkFolder({
      bytes: buildZstdArchive(compilerBuildFixtureEntries),
      rules: compilerArchiveRules.build,
      validateUnpackedSize: (unpackedBytes) =>
      {
        unpackedSizes.push(unpackedBytes);

        return Promise.resolve(null);
      },
    });

    expect(run.result).toEqual({ success: true, value: null });
    expect(unpackedSizes).toEqual([sumFixtureFileBodyBytes(compilerBuildFixtureEntries)]);
  });

  it('answers the refusal of the check of the unpacked size and writes nothing', async () =>
  {
    const run = await unpackIntoWorkFolder({
      bytes: buildZstdArchive(compilerBuildFixtureEntries),
      rules: compilerArchiveRules.build,
      validateUnpackedSize: () => Promise.resolve(DISK_FULL_ERROR),
    });

    expect(run.result).toEqual({ success: false, error: DISK_FULL_ERROR });
    expect(await isPathPresent(run.targetFolderPath)).toBe(false);
  });

  it('unpacks both archives of a compiler release into one folder, links and modes as they hold them', async () =>
  {
    const targetFolderPath = path.join(await createTemporaryFolder(), 'release');
    const compilerFixtures: [ArchiveRules, ArchiveFixtureEntry[]][] = [
      [compilerArchiveRules.build, compilerBuildFixtureEntries],
      [compilerArchiveRules['proof-kit'], compilerProofKitFixtureEntries],
    ];

    for (const [rules, entries] of compilerFixtures)
    {
      const run = await unpackIntoWorkFolder({
        bytes: buildZstdArchive(entries),
        rules: rules,
        targetFolderPath: targetFolderPath,
      });

      expect(run.result).toEqual({ success: true, value: null });
    }

    expect((await fs.stat(path.join(targetFolderPath, 'rattle'))).mode & 0o777).toBe(toSystemFileMode(0o755));
    expect((await fs.stat(path.join(targetFolderPath, 'VERSION'))).mode & 0o777).toBe(toSystemFileMode(0o644));
    expect(await loadUnpackedArchiveLink(path.join(targetFolderPath, 'std/core.rts')))
      .toEqual(buildSystemArchiveLink('core.rto', 'the object of core'));
    expect(await fs.readFile(path.join(targetFolderPath, 'prove/linux_logic.hashes'), 'utf8')).toBe('hashes');
  });

  // The extraction of tar waits for ever on a link whose target is named as the first folder of its own path.
  it('unpacks a link to a file named as the top folder of the link', async () =>
  {
    const run = await unpackIntoWorkFolder({
      bytes: buildZstdArchive([
        { path: 'antt/bin/antt', type: 'File', mode: 0o755, body: '#!/bin/sh\necho antt\n' },
        { path: 'antt/bin/antt-4', type: 'SymbolicLink', mode: 0o777, body: 'antt' },
      ]),
      rules: compilerArchiveRules.build,
    });

    expect(run.result).toEqual({ success: true, value: null });
    expect(await loadUnpackedArchiveLink(path.join(run.targetFolderPath, 'antt/bin/antt-4')))
      .toEqual(buildSystemArchiveLink('antt', '#!/bin/sh\necho antt\n'));
  }, 2000);

  // The extraction of tar waits for ever on such a file too, so the walk before it has to refuse the archive.
  it('refuses a package whose global pax header puts the top folder as a link target on a file', async () =>
  {
    const run = await unpackIntoWorkFolder({
      bytes: buildRawGzipTarball({
        blocks: [
          buildPaxBlock({ fields: { linkpath: 'src' }, isGlobal: true }),
          ...buildFixtureEntryBlocks({ path: 'src/lib.rt', type: 'File', mode: 0o644, body: 'fn main() {}' }),
        ],
      }),
      rules: packageArchiveRules,
    });

    expect(run.result.success ? null : run.result.error.code).toBe('archive-entry-refused');
    expect(await isPathPresent(run.targetFolderPath)).toBe(false);
  }, 2000);

  it('writes the entries the walk reads, not an inner archive behind a second layer of compression', async () =>
  {
    const polyglot = buildZstdPolyglotTarball();

    const run = await unpackIntoWorkFolder({ bytes: polyglot.bytes, rules: packageArchiveRules });

    expect(run.result).toEqual({ success: true, value: null });
    // The file of the outer tar, which the walk admitted, stands on disk; the file that only the inner tar holds does
    // not, so the extract read the one tar the walk read.
    expect(await fs.readFile(path.join(run.targetFolderPath, 'src/lib.rt'), 'utf8')).toBe(polyglot.outerSourceText);
    expect(await isPathPresent(path.join(run.targetFolderPath, polyglot.innerOnlyPath))).toBe(false);
  });
});
