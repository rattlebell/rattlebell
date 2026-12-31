import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import { describe, expect, it } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';

import type { FreeDiskBytesLoader } from './file-system.ts';
import type { UnpackedArchiveStore } from './unpacked-archive-store.ts';

import {
  buildZstdArchive,
  compilerProofKitFixtureEntries,
  sumFixtureFileBodyBytes,
} from '@rattlebell/archive/archive.fixtures';
import { compilerArchiveRules } from '@rattlebell/archive/compiler-archive-rules';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { specLockedRelease, specProofKitBytes } from '../testing/compiler-release.ts';
import { DEAD_PID } from '../testing/dead-process.ts';
import { loadPermissionBits } from '../testing/permission-bits.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { buildOwnedNamePrefix, loadCurrentEntryOwner } from './entry-owner.ts';
import { loadFreeDiskBytes } from './file-system.ts';
import { formatByteSize } from './format-byte-size.ts';
import { createUnpackedArchiveStore } from './unpacked-archive-store.ts';

const createStore = (
  rootFolderPath: string,
  loadFreeBytes: FreeDiskBytesLoader = loadFreeDiskBytes,
): UnpackedArchiveStore<string> =>
{
  return createUnpackedArchiveStore<string>({
    rootFolderPath: rootFolderPath,
    rules: compilerArchiveRules['proof-kit'],
    toRelativeFolderPath: (key) => key,
    loadFreeDiskBytes: loadFreeBytes,
  });
};

const addKit = async (
  store: UnpackedArchiveStore<string>,
  archive: Readable = Readable.from([specProofKitBytes]),
): Promise<BellResult<{ folderPath: string; }>> =>
{
  return store.add({
    key: 'kit',
    archive: archive,
    expectedIntegrity: specLockedRelease.proofKitIntegrity,
    expectedSizeBytes: specProofKitBytes.length,
  });
};

const addPrepared = async (
  store: UnpackedArchiveStore<string>,
  prepareTree: (treeFolderPath: string) => Promise<BellResult<null>>,
): Promise<BellResult<{ folderPath: string; }>> =>
{
  return store.add({
    key: 'kit',
    archive: Readable.from([specProofKitBytes]),
    expectedIntegrity: specLockedRelease.proofKitIntegrity,
    expectedSizeBytes: specProofKitBytes.length,
    prepareTree: prepareTree,
  });
};

const buildFreeDiskBytesSequence = (answers: number[]): FreeDiskBytesLoader =>
{
  const pending = [...answers];

  return () =>
  {
    return Promise.resolve({ success: true, value: pending.shift() ?? 0 });
  };
};

describe('the cache tag of createUnpackedArchiveStore', () =>
{
  it('marks the root as a cache once an archive stands in it', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const store = createStore(rootFolderPath);

    expect((await addKit(store)).success).toBe(true);
    // Backup programs compare these first 43 bytes.
    expect((await readFile(join(rootFolderPath, 'CACHEDIR.TAG'), 'utf8')).slice(0, 43))
      .toBe('Signature: 8a477f597d28d172789f06886806bc55');
    expect((await readdir(rootFolderPath)).toSorted()).toEqual(['CACHEDIR.TAG', 'kit']);
  });

  it('leaves a tag that stands there as it is', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const tagPath = join(rootFolderPath, 'CACHEDIR.TAG');

    await writeFile(tagPath, 'mine');
    expect((await addKit(createStore(rootFolderPath))).success).toBe(true);
    expect(await readFile(tagPath, 'utf8')).toBe('mine');
  });

  it('adds the archive also where the tag cannot be written', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const store = createStore(rootFolderPath);

    await mkdir(join(rootFolderPath, 'CACHEDIR.TAG'));
    expect((await addKit(store)).success).toBe(true);
    expect(await store.has('kit')).toBe(true);
  });
});

describe('add of createUnpackedArchiveStore', () =>
{
  it('prepares the unpacked tree before it stands, and places what the prepare wrote read-only', async () =>
  {
    const store = createStore(await createTemporaryFolder());
    const folderPath = store.getFolderPath('kit');

    const outcome = await addPrepared(store, async (treeFolderPath) =>
    {
      expect(await store.has('kit')).toBe(false);
      expect(await readFile(join(treeFolderPath, 'prove', 'linux_logic.hashes'), 'utf8')).toBe('hashes');
      await writeFile(join(treeFolderPath, 'prove', 'prepared.txt'), 'prepared');

      return { success: true, value: null };
    });

    expect(outcome).toEqual({ success: true, value: { folderPath: folderPath } });
    expect(await readFile(join(folderPath, 'prove', 'prepared.txt'), 'utf8')).toBe('prepared');
    expect(await loadPermissionBits(join(folderPath, 'prove', 'prepared.txt')) & 0o222).toBe(0);
  });

  it('answers the failure of the prepare and leaves no folder', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const store = createStore(rootFolderPath);
    const prepareFailure = { code: 'build-failed', message: 'The prepare failed.', fix: 'Mend the prepare.' } as const;

    const outcome = await addPrepared(store, () => Promise.resolve({ success: false, error: prepareFailure }));

    expect(outcome).toEqual({ success: false, error: prepareFailure });
    expect(await readdir(rootFolderPath)).toEqual([]);
  });

  it('refuses other bytes than the integrity names before it unpacks one, and leaves no folder', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();

    const outcome = await addKit(createStore(rootFolderPath), Readable.from([buildZstdArchive([])]));

    expect(getSpecError(outcome).code).toBe('integrity-mismatch');
    expect(await readdir(rootFolderPath)).toEqual([]);
  });

  it('sweeps the work folder a killed bell left beside the key', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const owner = getSpecValue(await loadCurrentEntryOwner());
    await mkdir(join(rootFolderPath, `${buildOwnedNamePrefix('.unpack-', { ...owner, pid: DEAD_PID })}aaaaaa`));

    getSpecValue(await addKit(createStore(rootFolderPath)));

    expect(await readdir(rootFolderPath)).toEqual(['CACHEDIR.TAG', 'kit']);
  });

  it('refuses an archive the free space cannot hold before it reads a byte', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const store = createStore(rootFolderPath, buildFreeDiskBytesSequence([specProofKitBytes.length - 1]));
    const archive = Readable.from([specProofKitBytes]);

    const error = getSpecError(await addKit(store, archive));

    expect(error.code).toBe('disk-space-insufficient');
    expect(error.message).toBe(
      `rattlebell needs ${
        formatByteSize(specProofKitBytes.length)
      } free in ${rootFolderPath} for the archive, but its file system has ${
        formatByteSize(specProofKitBytes.length - 1)
      } free.`,
    );
    expect(error.fix).toContain('Free at least 1 byte more on the file system of');
    expect(error.fix).toContain('RATTLEBELL_HOME');
    expect(archive.destroyed).toBe(true);
    expect(await readdir(rootFolderPath)).toEqual([]);
  });

  it('refuses an archive whose unpacked files the free space cannot hold before it writes one', async () =>
  {
    const rootFolderPath = await createTemporaryFolder();
    const store = createStore(rootFolderPath, buildFreeDiskBytesSequence([specProofKitBytes.length, 0]));

    const error = getSpecError(await addKit(store));

    expect(error.code).toBe('disk-space-insufficient');
    expect(error.message).toBe(
      `rattlebell needs ${
        formatByteSize(sumFixtureFileBodyBytes(compilerProofKitFixtureEntries))
      } free in ${rootFolderPath} for the unpacked archive, but its file system has 0 bytes free.`,
    );
    expect(await readdir(rootFolderPath)).toEqual([]);
  });
});
