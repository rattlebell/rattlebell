import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { gunzipSync } from 'node:zlib';

import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { describe, expect, it } from 'vitest';

import { buildFileEntries, buildGzipArchive } from './archive.fixtures.ts';
import { writePackageFiles } from './unpack-package.ts';

const name = 'main.rt';
const tar = gunzipSync(buildGzipArchive(buildFileEntries({ [name]: 'fn main() {}\n'.repeat(500) })));

describe('writePackageFiles', () =>
{
  it.each([256, 1024])('stops when the source fails after %i bytes', async (length) =>
  {
    const folder = await createTemporaryFolder();

    // Interrupt the read in the header or in the body of the file.
    async function* interrupted(): AsyncGenerator<Uint8Array>
    {
      yield tar.subarray(0, length);
      await setImmediate();
      throw new Error('interrupted read');
    }

    await expect(writePackageFiles(interrupted(), folder, new Set([name]))).rejects.toThrow('interrupted read');
  });

  it('propagates a failed exclusive write and leaves the earlier file alone', async () =>
  {
    const folder = await createTemporaryFolder();
    const path = join(folder, name);
    await writeFile(path, 'earlier');
    const writing = writePackageFiles(tar, folder, new Set([name]));
    await expect(writing).rejects.toMatchObject({ code: 'EEXIST' });
    expect(await readFile(path, 'utf8')).toBe('earlier');
  });

  it('writes only files admitted by the first read', async () =>
  {
    const folder = await createTemporaryFolder();
    const writing = writePackageFiles(tar, folder, new Set(['other.rt']));
    await expect(writing).rejects.toThrow('changed after inspection');
    expect(await readdir(folder)).toEqual([]);
  });

  it('requires every file admitted by the first read', async () =>
  {
    const folder = await createTemporaryFolder();
    const writing = writePackageFiles(tar, folder, new Set([name, 'other.rt']));
    await expect(writing).rejects.toThrow('before all its files were written');
  });
});
