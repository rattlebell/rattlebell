import type * as FileSystem from 'node:fs/promises';

import { rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, it, vi } from 'vitest';

import { isPathPresent } from '../testing/path-presence.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { openSavedPrefix, savePrefix } from './partial-download.ts';

vi.mock('node:fs/promises', async (importOriginal) =>
{
  const actual = await importOriginal<typeof FileSystem>();

  return { ...actual, rename: vi.fn(actual.rename) };
});

const actualFileSystem = await vi.importActual<typeof FileSystem>('node:fs/promises');

// Every file a spec replaces is open, so the rule of Windows for an open file comes down to one for a file that exists.
const refuseToReplaceFiles: typeof rename = async (from, to) =>
{
  if (await isPathPresent(String(to)))
  {
    throw Object.assign(new Error('operation not permitted, rename'), { code: 'EPERM' });
  }

  await actualFileSystem.rename(from, to);
};

it('saves a longer part while the shorter one is open, where the system replaces no open file', async () =>
{
  vi.mocked(rename).mockImplementation(refuseToReplaceFiles);
  const folder = await createTemporaryFolder();
  const target = join(folder, 'build');
  const archiveFile = join(folder, 'download');
  const save = async (text: string): Promise<void> =>
  {
    await writeFile(archiveFile, text);
    await savePrefix(target, archiveFile, 10);
  };

  await save('abc');
  const shorter = await openSavedPrefix(target, 10);
  await save('abcdef');
  const longer = await openSavedPrefix(target, 10);

  expect(await shorter?.file.readFile('utf8')).toBe('abc');
  expect(await longer?.file.readFile('utf8')).toBe('abcdef');
  await shorter?.file.close();
  await longer?.file.close();
});
