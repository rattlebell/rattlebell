import type * as FileSystem from 'node:fs/promises';

import { rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { beforeEach, expect, it, vi } from 'vitest';

import { isPathPresent } from '../testing/path-presence.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { openSavedPrefix, savePrefix } from './partial-download.ts';

// Every call stays real; a spec may give rename the rules of Windows.
vi.mock('node:fs/promises', { spy: true });

const actualFileSystem = await vi.importActual<typeof FileSystem>('node:fs/promises');

const refuseRename = (): never =>
{
  throw Object.assign(new Error('operation not permitted, rename'), { code: 'EPERM' });
};

beforeEach(() =>
{
  vi.mocked(rename).mockReset();
});

const TOTAL_BYTES = 10;

const createDownload = async () =>
{
  const folder = await createTemporaryFolder();
  const target = join(folder, 'build');
  const archiveFile = join(folder, 'download');

  return {
    archiveFile: archiveFile,
    save: async (text: string): Promise<void> =>
    {
      await writeFile(archiveFile, text);
      await savePrefix(target, archiveFile, TOTAL_BYTES);
    },
    open: () => openSavedPrefix(target, TOTAL_BYTES),
  };
};

it('saves a longer part while the shorter one is open, where the system replaces no open file', async () =>
{
  // Every file replaced here is open, so the rule for an open file comes down to one for a file that exists.
  vi.mocked(rename).mockImplementation(async (from, to) =>
  {
    return (await isPathPresent(String(to))) ? refuseRename() : actualFileSystem.rename(from, to);
  });
  const download = await createDownload();

  await download.save('abc');
  const shorter = await download.open();
  await download.save('abcdef');
  const longer = await download.open();

  expect(await shorter?.file.readFile('utf8')).toBe('abc');
  expect(await longer?.file.readFile('utf8')).toBe('abcdef');
  await shorter?.file.close();
  await longer?.file.close();
});

it('keeps the shorter part where another program holds the longer one', async () =>
{
  const download = await createDownload();

  await download.save('abc');
  vi.mocked(rename).mockImplementation(async (from, to) =>
  {
    return from === download.archiveFile ? refuseRename() : actualFileSystem.rename(from, to);
  });
  await download.save('abcdef');
  const kept = await download.open();

  expect(await kept?.file.readFile('utf8')).toBe('abc');
  await kept?.file.close();
});
