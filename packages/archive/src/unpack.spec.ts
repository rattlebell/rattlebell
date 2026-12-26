import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { gzipSync } from 'node:zlib';

import { afterEach, describe, expect, it } from 'vitest';

import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { Integrity } from '@rattlebell/contract/versions';

import {
  buildFixtureEntryBlocks,
  buildGzipTarball,
  buildPaxBlock,
  buildRawGzipTarball,
  buildToolchainTarball,
  buildZstdArchive,
  buildZstdPolyglotTarball,
  compilerBuildFixtureEntries,
  compilerProofKitFixtureEntries,
  createTemporaryFolder,
  PACKAGE_MANIFEST,
  PROOF_KIT_FIXTURE_ENTRIES,
  removeTemporaryFolders,
  sumFixtureFileBodyBytes,
  TOOLCHAIN_FIXTURE_ENTRIES,
  writeFolderFiles,
} from './archive.fixtures.ts';
import type { ArchiveFixtureEntry } from './archive.fixtures.ts';
import { compilerArchiveRules } from './compiler-archive-rules.ts';
import { computeIntegrity } from './integrity.ts';
import { packPackageFolder } from './pack.ts';
import { proofKitArchiveRules } from './proof-kit-rules.ts';
import type { ArchiveRules } from './rules.ts';
import { packageArchiveRules } from './rules.ts';
import { toolchainArchiveRules } from './toolchain-rules.ts';
import { spoolVerifiedArchive, unpackArchive } from './unpack.ts';

const PACKAGE_FILES: Record<string, string> = {
  'rattlebell.json': JSON.stringify(PACKAGE_MANIFEST),
  'src/lib.rt': 'fn main() {}',
  'README.md': '# Demo',
};

const DISK_FULL_ERROR: BellError = {
  code: 'disk-space-insufficient',
  message: 'The disk is full.',
  fix: 'Free space.',
};

afterEach(async () =>
{
  await removeTemporaryFolders();
});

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

const buildRefusedBytes = async (): Promise<Buffer> =>
{
  return buildGzipTarball({
    files: { ...PACKAGE_FILES, 'build.sh': 'echo' },
    entryPaths: ['rattlebell.json', 'build.sh'],
  });
};

const listFolderFiles = async (folderPath: string): Promise<string[]> =>
{
  const entries = await fs.readdir(folderPath, { recursive: true, withFileTypes: true });

  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name));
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
  const kitBytes = buildZstdArchive(PROOF_KIT_FIXTURE_ENTRIES);

  it('writes the bytes of the archive into its file and nothing beside it', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const archiveFilePath = path.join(folderPath, 'kit.tar.zst');

    const spooled = await spoolVerifiedArchive({
      stream: Readable.from([kitBytes]),
      archiveFilePath: archiveFilePath,
      expectedIntegrity: computeIntegrity(kitBytes),
      expectedSizeBytes: kitBytes.length,
      rules: proofKitArchiveRules,
    });

    expect(spooled).toEqual({ success: true, value: null });
    expect(await listFolderFiles(folderPath)).toEqual([archiveFilePath]);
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
      rules: proofKitArchiveRules,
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

    const filePaths = await listFolderFiles(run.targetFolderPath);
    expect(filePaths.map((filePath) => path.relative(run.targetFolderPath, filePath)).toSorted()).toEqual(
      Object.keys(PACKAGE_FILES).toSorted(),
    );

    for (const filePath of filePaths)
    {
      const relativePath = path.relative(run.targetFolderPath, filePath);
      expect(relativePath.startsWith('..') || path.isAbsolute(relativePath)).toBe(false);
      expect(await fs.readFile(filePath, 'utf8')).toBe(PACKAGE_FILES[relativePath]);
      expect((await fs.stat(filePath)).mode & 0o777).toBe(0o644);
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

  it('writes build/rattle of a toolchain executable and every other file not', async () =>
  {
    const run = await unpackIntoWorkFolder({
      bytes: buildToolchainTarball(TOOLCHAIN_FIXTURE_ENTRIES),
      rules: toolchainArchiveRules,
    });

    expect(run.result).toEqual({ success: true, value: null });
    expect((await fs.stat(path.join(run.targetFolderPath, 'build/rattle'))).mode & 0o777).toBe(0o755);

    for (const filePath of ['library/core/lib.rt', 'LICENSE', 'NOTICE'])
    {
      expect((await fs.stat(path.join(run.targetFolderPath, filePath))).mode & 0o777).toBe(0o644);
    }
  });

  it('answers integrity-mismatch for a toolchain before it writes any byte, with the fix of a toolchain', async () =>
  {
    const run = await unpackIntoWorkFolder({
      bytes: buildToolchainTarball(TOOLCHAIN_FIXTURE_ENTRIES),
      rules: toolchainArchiveRules,
      expectedIntegrity: computeIntegrity(Buffer.from('other')),
    });

    expect(run.result.success ? null : run.result.error.code).toBe('integrity-mismatch');
    expect(run.result.success ? null : run.result.error.fix).toContain('does not match its integrity');
    expect(await isPathPresent(run.targetFolderPath)).toBe(false);
  });

  it.each<{ name: string; entries: ArchiveFixtureEntry[]; cause: string; }>([
    {
      name: 'a link',
      entries: [
        ...TOOLCHAIN_FIXTURE_ENTRIES,
        { path: 'library/core/link.rt', type: 'SymbolicLink', mode: 0o777, body: 'lib.rt' },
      ],
      cause: 'it is neither a regular file nor a directory',
    },
    {
      name: 'a path outside the allowlist',
      entries: [...TOOLCHAIN_FIXTURE_ENTRIES, { path: 'x.md', type: 'File', mode: 0o644, body: 'x' }],
      cause: 'its path is outside the allowlist of a toolchain',
    },
    {
      name: 'an executable library file',
      entries: [...TOOLCHAIN_FIXTURE_ENTRIES, { path: 'library/run', type: 'File', mode: 0o755, body: 'x' }],
      cause: 'only the compiler of a toolchain may be executable',
    },
    {
      name: 'a compiler that is not executable',
      entries: [{ path: 'build/rattle', type: 'File', mode: 0o644, body: 'x' }],
      cause: 'the compiler build/rattle is not executable',
    },
  ])('refuses a toolchain with $name and writes nothing', async (testCase) =>
  {
    const run = await unpackIntoWorkFolder({
      bytes: buildToolchainTarball(testCase.entries),
      rules: toolchainArchiveRules,
    });

    expect(run.result.success ? null : run.result.error.code).toBe('archive-entry-refused');
    expect(run.result.success ? null : run.result.error.message).toContain(testCase.cause);
    expect(await isPathPresent(run.targetFolderPath)).toBe(false);
  });

  it('refuses a package with a refused entry and writes nothing', async () =>
  {
    const run = await unpackIntoWorkFolder({ bytes: await buildRefusedBytes(), rules: packageArchiveRules });

    expect(run.result.success ? null : run.result.error.code).toBe('archive-entry-refused');
    expect(await isPathPresent(run.targetFolderPath)).toBe(false);
  });

  it('hands the bytes of the files in sum to the check of the unpacked size', async () =>
  {
    const unpackedSizes: number[] = [];

    const run = await unpackIntoWorkFolder({
      bytes: buildToolchainTarball(TOOLCHAIN_FIXTURE_ENTRIES),
      rules: toolchainArchiveRules,
      validateUnpackedSize: (unpackedBytes) =>
      {
        unpackedSizes.push(unpackedBytes);

        return Promise.resolve(null);
      },
    });

    expect(run.result).toEqual({ success: true, value: null });
    expect(unpackedSizes).toEqual([sumFixtureFileBodyBytes(TOOLCHAIN_FIXTURE_ENTRIES)]);
  });

  it('answers the refusal of the check of the unpacked size and writes nothing', async () =>
  {
    const run = await unpackIntoWorkFolder({
      bytes: buildToolchainTarball(TOOLCHAIN_FIXTURE_ENTRIES),
      rules: toolchainArchiveRules,
      validateUnpackedSize: () => Promise.resolve(DISK_FULL_ERROR),
    });

    expect(run.result).toEqual({ success: false, error: DISK_FULL_ERROR });
    expect(await isPathPresent(run.targetFolderPath)).toBe(false);
  });

  it('unpacks a zstd proof kit archive with the modes it holds', async () =>
  {
    const run = await unpackIntoWorkFolder({
      bytes: buildZstdArchive(PROOF_KIT_FIXTURE_ENTRIES),
      rules: proofKitArchiveRules,
    });

    expect(run.result).toEqual({ success: true, value: null });

    const filePaths = await listFolderFiles(run.targetFolderPath);
    expect(filePaths.map((filePath) => path.relative(run.targetFolderPath, filePath)).toSorted()).toEqual(
      PROOF_KIT_FIXTURE_ENTRIES.filter((entry) => entry.type === 'File').map((entry) => entry.path).toSorted(),
    );
    expect(await fs.readFile(path.join(run.targetFolderPath, 'build/checked/logic.tar'), 'utf8')).toBe(
      'recorded results',
    );
    expect((await fs.stat(path.join(run.targetFolderPath, 'build/checked/logic.tar'))).mode & 0o777).toBe(0o755);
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

    expect((await fs.stat(path.join(targetFolderPath, 'rattle'))).mode & 0o777).toBe(0o755);
    expect((await fs.stat(path.join(targetFolderPath, 'VERSION'))).mode & 0o777).toBe(0o644);
    expect(await fs.readlink(path.join(targetFolderPath, 'std/core.rts'))).toBe('core.rto');
    expect(await fs.readFile(path.join(targetFolderPath, 'std/core.rts'), 'utf8')).toBe('the object of core');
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
    expect(await fs.readlink(path.join(run.targetFolderPath, 'antt/bin/antt-4'))).toBe('antt');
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

  it.each([
    ['to a file the archive lacks', 'core.rti'],
    ['out of its folder', '../rattle'],
  ])('refuses a build archive with a link %s and writes nothing', async (_, target) =>
  {
    const run = await unpackIntoWorkFolder({
      bytes: buildZstdArchive([
        ...compilerBuildFixtureEntries,
        { path: 'std/link', type: 'SymbolicLink', mode: 0o777, body: target },
      ]),
      rules: compilerArchiveRules.build,
    });

    expect(run.result.success ? null : run.result.error.code).toBe('archive-entry-refused');
    expect(await isPathPresent(run.targetFolderPath)).toBe(false);
  });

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
