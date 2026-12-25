import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { create } from 'tar';

import { createTemporaryFolder, removeTemporaryFolders } from './archive.fixtures.ts';
import { unpackRecordedResult } from './recorded-result.ts';

describe('unpackRecordedResult', () =>
{
  let sourceFolderPath: string;
  let targetFolderPath: string;
  let archivePath: string;

  beforeEach(async () =>
  {
    const folderPath = await createTemporaryFolder();

    sourceFolderPath = join(folderPath, 'source');
    targetFolderPath = join(folderPath, 'target');
    archivePath = join(folderPath, 'abc.tar');
    await mkdir(join(sourceFolderPath, 'library'), { recursive: true });
    await mkdir(targetFolderPath);
    await writeFile(join(sourceFolderPath, 'library', 'core.theorem'), 'proved');
  });

  afterEach(removeTemporaryFolders);

  const unpackSpecRecord = async (key: string | null): Promise<boolean> =>
  {
    if (key !== null)
    {
      await writeFile(join(sourceFolderPath, 'key'), `${key}\n`);
    }

    await create({ file: archivePath, cwd: sourceFolderPath }, await readdir(sourceFolderPath));

    return unpackRecordedResult({ archivePath: archivePath, key: 'abc', folderPath: targetFolderPath });
  };

  it('unpacks a record that holds its key, and leaves the key out', async () =>
  {
    expect(await unpackSpecRecord('abc')).toBe(true);
    expect(await readdir(targetFolderPath)).toEqual(['library']);
    expect(await readFile(join(targetFolderPath, 'library', 'core.theorem'), 'utf8')).toBe('proved');
  });

  it('refuses a record with the key of another, and one without a key', async () =>
  {
    expect(await unpackSpecRecord(null)).toBe(false);
    expect(await unpackSpecRecord('abd')).toBe(false);
  });

  it('refuses a record with a link, and unpacks no link', async () =>
  {
    await symlink('/etc/passwd', join(sourceFolderPath, 'library', 'link'));

    expect(await unpackSpecRecord('abc')).toBe(false);
    expect(await readdir(join(targetFolderPath, 'library'))).toEqual(['core.theorem']);
  });
});
