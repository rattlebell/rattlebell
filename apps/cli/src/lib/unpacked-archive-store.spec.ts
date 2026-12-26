import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import { describe, expect, it } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';

import type { UnpackedArchiveStore } from './unpacked-archive-store.ts';

import { buildZstdArchive, compilerProofKitFixtureEntries } from '@rattlebell/archive/archive.fixtures';
import { compilerArchiveRules } from '@rattlebell/archive/compiler-archive-rules';
import { computeIntegrity } from '@rattlebell/archive/integrity';

import { loadPermissionBits } from '../testing/permission-bits.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { loadFreeDiskBytes } from './file-system.ts';
import { createUnpackedArchiveStore } from './unpacked-archive-store.ts';

const ARCHIVE_BYTES = buildZstdArchive(compilerProofKitFixtureEntries);

const createStore = (rootFolderPath: string): UnpackedArchiveStore<string> =>
{
  return createUnpackedArchiveStore<string>({
    rootFolderPath: rootFolderPath,
    rules: compilerArchiveRules['proof-kit'],
    toRelativeFolderPath: (key) => key,
    loadFreeDiskBytes: loadFreeDiskBytes,
  });
};

const addPrepared = async (
  store: UnpackedArchiveStore<string>,
  prepareTree: (treeFolderPath: string) => Promise<BellResult<null>>,
): Promise<BellResult<{ folderPath: string; }>> =>
{
  return store.add({
    key: 'kit',
    archive: Readable.from([ARCHIVE_BYTES]),
    expectedIntegrity: computeIntegrity(ARCHIVE_BYTES),
    expectedSizeBytes: ARCHIVE_BYTES.length,
    prepareTree: prepareTree,
  });
};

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
});
