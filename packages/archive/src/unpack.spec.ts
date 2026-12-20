import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { gzipSync } from 'node:zlib';

import { afterEach, describe, expect, it } from 'vitest';

import {
  buildGzipTarball,
  buildToolchainTarball,
  createTemporaryFolder,
  PACKAGE_MANIFEST,
  removeTemporaryFolders,
  TOOLCHAIN_FIXTURE_ENTRIES,
  writeFolderFiles,
} from './archive.fixtures.ts';
import type { ToolchainFixtureEntry } from './archive.fixtures.ts';
import { computeIntegrity } from './integrity.ts';
import { packPackageFolder } from './pack.ts';
import { packageArchiveRules } from './rules.ts';
import { toolchainArchiveRules } from './toolchain-rules.ts';
import { unpackArchive } from './unpack.ts';

const PACKAGE_FILES: Record<string, string> = {
  'rattlebell.json': JSON.stringify(PACKAGE_MANIFEST),
  'src/lib.rt': 'fn main() {}',
  'README.md': '# Demo',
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

describe('unpackArchive', () =>
{
  it('unpacks a packed archive to the same files with mode 0o644, all inside the target', async () =>
  {
    const bytes = await packPackageBytes();
    const targetFolderPath = path.join(await createTemporaryFolder(), 'deep', 'target');

    const result = await unpackArchive({
      stream: Readable.from([bytes]),
      targetFolderPath: targetFolderPath,
      expectedIntegrity: computeIntegrity(bytes),
      rules: packageArchiveRules,
    });

    expect(result).toEqual({ success: true, value: null });

    const filePaths = await listFolderFiles(targetFolderPath);
    expect(filePaths.map((filePath) => path.relative(targetFolderPath, filePath)).toSorted()).toEqual(
      Object.keys(PACKAGE_FILES).toSorted(),
    );

    for (const filePath of filePaths)
    {
      const relativePath = path.relative(targetFolderPath, filePath);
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
    const targetFolderPath = path.join(await createTemporaryFolder(), 'target');

    const result = await unpackArchive({
      stream: Readable.from([bytes]),
      targetFolderPath: targetFolderPath,
      expectedIntegrity: computeIntegrity(bytes),
      rules: packageArchiveRules,
    });

    expect(result).toEqual({ success: true, value: null });
  }, 2000);

  it('answers integrity-mismatch and writes nothing', async () =>
  {
    const bytes = await packPackageBytes();
    const targetFolderPath = path.join(await createTemporaryFolder(), 'target');

    const result = await unpackArchive({
      stream: Readable.from([bytes]),
      targetFolderPath: targetFolderPath,
      expectedIntegrity: computeIntegrity(Buffer.from('other')),
      rules: packageArchiveRules,
    });

    expect(result.success ? null : result.error.code).toBe('integrity-mismatch');
    expect(await isPathPresent(targetFolderPath)).toBe(false);
  });

  it('writes build/rattle of a toolchain executable and every other file not', async () =>
  {
    const bytes = buildToolchainTarball(TOOLCHAIN_FIXTURE_ENTRIES);
    const targetFolderPath = path.join(await createTemporaryFolder(), 'toolchain');

    const result = await unpackArchive({
      stream: Readable.from([bytes]),
      targetFolderPath: targetFolderPath,
      expectedIntegrity: computeIntegrity(bytes),
      rules: toolchainArchiveRules,
    });

    expect(result).toEqual({ success: true, value: null });
    expect((await fs.stat(path.join(targetFolderPath, 'build/rattle'))).mode & 0o777).toBe(0o755);

    for (const filePath of ['library/core/lib.rt', 'LICENSE', 'NOTICE'])
    {
      expect((await fs.stat(path.join(targetFolderPath, filePath))).mode & 0o777).toBe(0o644);
    }
  });

  it('answers integrity-mismatch for a toolchain before it writes any byte, with the fix of a toolchain', async () =>
  {
    const bytes = buildToolchainTarball(TOOLCHAIN_FIXTURE_ENTRIES);
    const targetFolderPath = path.join(await createTemporaryFolder(), 'toolchain');

    const result = await unpackArchive({
      stream: Readable.from([bytes]),
      targetFolderPath: targetFolderPath,
      expectedIntegrity: computeIntegrity(Buffer.from('other')),
      rules: toolchainArchiveRules,
    });

    expect(result.success ? null : result.error.code).toBe('integrity-mismatch');
    expect(result.success ? null : result.error.fix).toContain('does not match its integrity');
    expect(await isPathPresent(targetFolderPath)).toBe(false);
  });

  it.each<[string, ToolchainFixtureEntry[]]>([
    ['a link', [...TOOLCHAIN_FIXTURE_ENTRIES, { path: 'library/link', type: 'SymbolicLink', mode: 0o777, body: '' }]],
    ['a path outside the allowlist', [...TOOLCHAIN_FIXTURE_ENTRIES, {
      path: 'x.md',
      type: 'File',
      mode: 0o644,
      body: 'x',
    }]],
    ['an executable library file', [...TOOLCHAIN_FIXTURE_ENTRIES, {
      path: 'library/run',
      type: 'File',
      mode: 0o755,
      body: 'x',
    }]],
    ['a compiler that is not executable', [{ path: 'build/rattle', type: 'File', mode: 0o644, body: 'x' }]],
  ])('refuses a toolchain with %s and writes nothing', async (_, entries) =>
  {
    const bytes = buildToolchainTarball(entries);
    const targetFolderPath = path.join(await createTemporaryFolder(), 'toolchain');

    const result = await unpackArchive({
      stream: Readable.from([bytes]),
      targetFolderPath: targetFolderPath,
      expectedIntegrity: computeIntegrity(bytes),
      rules: toolchainArchiveRules,
    });

    expect(result.success ? null : result.error.code).toBe('archive-entry-refused');
    expect(await isPathPresent(targetFolderPath)).toBe(false);
  });

  it('refuses an archive with a refused entry and leaves an absent target absent, an empty one empty', async () =>
  {
    const bytes = await buildRefusedBytes();
    const absentFolderPath = path.join(await createTemporaryFolder(), 'target');
    const emptyFolderPath = await createTemporaryFolder();

    for (const targetFolderPath of [absentFolderPath, emptyFolderPath])
    {
      const result = await unpackArchive({
        stream: Readable.from([bytes]),
        targetFolderPath: targetFolderPath,
        expectedIntegrity: computeIntegrity(bytes),
        rules: packageArchiveRules,
      });

      expect(result.success ? null : result.error.code).toBe('archive-entry-refused');
    }

    expect(await isPathPresent(absentFolderPath)).toBe(false);
    expect(await fs.readdir(emptyFolderPath)).toEqual([]);
  });

  it('answers unpack-target-not-empty and leaves the target as it was', async () =>
  {
    const bytes = await packPackageBytes();
    const targetFolderPath = await createTemporaryFolder();
    await fs.writeFile(path.join(targetFolderPath, 'keep.txt'), 'keep');

    const result = await unpackArchive({
      stream: Readable.from([bytes]),
      targetFolderPath: targetFolderPath,
      expectedIntegrity: computeIntegrity(bytes),
      rules: packageArchiveRules,
    });

    expect(result.success ? null : result.error.code).toBe('unpack-target-not-empty');
    expect(await fs.readdir(targetFolderPath)).toEqual(['keep.txt']);
  });
});
