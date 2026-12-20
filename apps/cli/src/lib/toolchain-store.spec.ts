import { mkdir, readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import { describe, expect, it } from 'vitest';

import type { ArchiveFixtureEntry } from '@rattlebell/archive/archive.fixtures';

import { buildToolchainTarball, TOOLCHAIN_FIXTURE_ENTRIES } from '@rattlebell/archive/archive.fixtures';
import { computeIntegrity } from '@rattlebell/archive/integrity';
import { rattleRevisionSchema, toolchainTargetSchema } from '@rattlebell/contract/toolchains';
import { integrityToHexDigest } from '@rattlebell/contract/versions';

import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { createProofKitStore, createToolchainStore } from './toolchain-store.ts';

const TOOLCHAIN_KEY = {
  target: toolchainTargetSchema.parse('x86_64-linux'),
  rattle: rattleRevisionSchema.parse('c'.repeat(40)),
  integrity: computeIntegrity(buildToolchainTarball(TOOLCHAIN_FIXTURE_ENTRIES)),
};

const buildToolchainStream = (entries: ArchiveFixtureEntry[]): Readable =>
{
  return Readable.from([buildToolchainTarball(entries)]);
};

const readRightsBits = async (path: string): Promise<number> =>
{
  const stats = await stat(path);

  return stats.mode & 0o777;
};

describe('createToolchainStore', () =>
{
  it('adds a toolchain at the folder of its target, commit, and hex integrity whole and read-only, with build/rattle executable', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const store = createToolchainStore(rootFolderPath);
    const folderPath = join(
      rootFolderPath,
      'x86_64-linux',
      TOOLCHAIN_KEY.rattle,
      integrityToHexDigest(TOOLCHAIN_KEY.integrity),
    );

    expect(store.getFolderPath(TOOLCHAIN_KEY)).toBe(folderPath);
    expect(await store.has(TOOLCHAIN_KEY)).toBe(false);

    const outcome = await store.add({
      key: TOOLCHAIN_KEY,
      archive: buildToolchainStream(TOOLCHAIN_FIXTURE_ENTRIES),
      expectedIntegrity: computeIntegrity(buildToolchainTarball(TOOLCHAIN_FIXTURE_ENTRIES)),
      expectedSizeBytes: null,
    });

    expect(outcome).toEqual({ success: true, value: { folderPath: folderPath } });
    expect(await store.has(TOOLCHAIN_KEY)).toBe(true);
    expect(await readFile(join(folderPath, 'library', 'core', 'lib.rt'), 'utf8')).toBe('fn main() {}');
    expect(await readRightsBits(join(folderPath, 'build', 'rattle'))).toBe(0o555);
    expect(await readRightsBits(folderPath) & 0o222).toBe(0);
    expect(await readdir(join(rootFolderPath, 'x86_64-linux', TOOLCHAIN_KEY.rattle))).toEqual([
      integrityToHexDigest(TOOLCHAIN_KEY.integrity),
    ]);
  });

  it('answers the folder of a present toolchain and unpacks nothing again', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const store = createToolchainStore(rootFolderPath);
    const bytes = buildToolchainTarball(TOOLCHAIN_FIXTURE_ENTRIES);
    const expectedIntegrity = computeIntegrity(bytes);

    await store.add({
      key: TOOLCHAIN_KEY,
      archive: Readable.from([bytes]),
      expectedIntegrity: expectedIntegrity,
      expectedSizeBytes: null,
    });
    const again = await store.add({
      key: TOOLCHAIN_KEY,
      archive: Readable.from([bytes]),
      expectedIntegrity: expectedIntegrity,
      expectedSizeBytes: null,
    });

    expect(again).toEqual({ success: true, value: { folderPath: store.getFolderPath(TOOLCHAIN_KEY) } });
    expect(await readdir(join(rootFolderPath, 'x86_64-linux', TOOLCHAIN_KEY.rattle))).toEqual([
      integrityToHexDigest(TOOLCHAIN_KEY.integrity),
    ]);
  });

  it('refuses an integrity mismatch before any byte is unpacked, and leaves no folder', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const store = createToolchainStore(rootFolderPath);

    const outcome = await store.add({
      key: TOOLCHAIN_KEY,
      archive: buildToolchainStream(TOOLCHAIN_FIXTURE_ENTRIES),
      expectedIntegrity: computeIntegrity(Buffer.from('other')),
      expectedSizeBytes: null,
    });

    expect(outcome.success ? '' : outcome.error.code).toBe('integrity-mismatch');
    expect(await store.has(TOOLCHAIN_KEY)).toBe(false);
    expect(await readdir(join(rootFolderPath, 'x86_64-linux', TOOLCHAIN_KEY.rattle))).toEqual([]);
  });

  it.each<{ title: string; extraEntry: ArchiveFixtureEntry; }>([
    {
      title: 'an executable file under library/',
      extraEntry: { path: 'library/core/tool.rt', type: 'File', mode: 0o755, body: 'fn tool() {}' },
    },
    {
      title: 'a link',
      extraEntry: { path: 'library/core/link.rt', type: 'SymbolicLink', mode: 0o777, body: '' },
    },
    {
      title: 'a path outside the allowlist',
      extraEntry: { path: 'share/doc.txt', type: 'File', mode: 0o644, body: 'doc' },
    },
  ])('refuses an archive with $title and leaves no folder', async (testCase) =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const store = createToolchainStore(rootFolderPath);

    const outcome = await store.add({
      key: TOOLCHAIN_KEY,
      archive: buildToolchainStream([...TOOLCHAIN_FIXTURE_ENTRIES, testCase.extraEntry]),
      expectedIntegrity: computeIntegrity(buildToolchainTarball([...TOOLCHAIN_FIXTURE_ENTRIES, testCase.extraEntry])),
      expectedSizeBytes: null,
    });

    expect(outcome.success ? '' : outcome.error.code).toBe('archive-entry-refused');
    expect(await store.has(TOOLCHAIN_KEY)).toBe(false);
    expect(await readdir(join(rootFolderPath, 'x86_64-linux', TOOLCHAIN_KEY.rattle))).toEqual([]);
  });
});

describe('createProofKitStore', () =>
{
  it('finds the proof kit of a toolchain at the folder of its target, commit, and hex integrity', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const proofKits = createProofKitStore(rootFolderPath);
    const folderPath = join(
      rootFolderPath,
      'x86_64-linux',
      TOOLCHAIN_KEY.rattle,
      integrityToHexDigest(TOOLCHAIN_KEY.integrity),
    );

    expect(proofKits.getFolderPath(TOOLCHAIN_KEY)).toBe(folderPath);
    expect(await proofKits.has(TOOLCHAIN_KEY)).toBe(false);

    await mkdir(folderPath, { recursive: true });

    expect(await proofKits.has(TOOLCHAIN_KEY)).toBe(true);
  });
});
