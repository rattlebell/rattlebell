import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { gunzipSync } from 'node:zlib';

import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { Parser } from 'tar';
import { describe, expect, it } from 'vitest';

import { buildFileEntries, buildGzipArchive } from './archive.fixtures.ts';
import { writePackageFiles } from './unpack-package.ts';

const name = 'main.rt';
const tar = gunzipSync(buildGzipArchive(buildFileEntries({ [name]: 'fn main() {}\n'.repeat(500) })));

describe('writePackageFiles', () =>
{
  it.each([false, true])('stops when the source fails partway through a file (yield first: %s)', async (yieldFirst) =>
  {
    const folder = await createTemporaryFolder();
    const parser = new Parser({ strict: true });
    const writing = writePackageFiles(parser, folder, new Set([name]));

    // The header and the first block of the body. The read can fail before the loop takes the entry or during a write.
    parser.write(tar.subarray(0, 1024));
    if (yieldFirst)
    {
      await setImmediate();
    }

    parser.abort(new Error('interrupted read'));
    await expect(writing).rejects.toThrow('interrupted read');
  });

  it('propagates a failed exclusive write and leaves the earlier file alone', async () =>
  {
    const folder = await createTemporaryFolder();
    const path = join(folder, name);
    await writeFile(path, 'earlier');
    const parser = new Parser({ strict: true });
    const writing = writePackageFiles(parser, folder, new Set([name]));

    parser.end(tar);
    await expect(writing).rejects.toMatchObject({ code: 'EEXIST' });
    expect(await readFile(path, 'utf8')).toBe('earlier');
  });

  it('writes only files admitted by the first read', async () =>
  {
    const folder = await createTemporaryFolder();
    const parser = new Parser({ strict: true });
    const writing = writePackageFiles(parser, folder, new Set(['other.rt']));

    parser.end(tar);
    await expect(writing).rejects.toThrow('changed after inspection');
    expect(await readdir(folder)).toEqual([]);
  });

  it('requires every file admitted by the first read', async () =>
  {
    const folder = await createTemporaryFolder();
    const parser = new Parser({ strict: true });
    const writing = writePackageFiles(parser, folder, new Set([name, 'other.rt']));

    parser.end(tar);
    await expect(writing).rejects.toThrow('before all its files were written');
  });
});
