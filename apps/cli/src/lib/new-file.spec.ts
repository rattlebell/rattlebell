import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';

import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { saveNewFile } from './new-file.ts';

const save = (filePath: string, isReplacing: boolean): Promise<BellResult<null>> =>
{
  return saveNewFile({
    filePath: filePath,
    content: 'new',
    isReplacing: isReplacing,
    exists: { code: 'docs-exists', commandText: 'bell docs', fix: 'Move it.' },
  });
};

describe('saveNewFile', () =>
{
  it.each([false, true])('writes a file where none stands, with isReplacing %s', async (isReplacing) =>
  {
    const folderPath = await createTemporaryFolder();

    expect(await save(join(folderPath, 'page.md'), isReplacing)).toEqual({ success: true, value: null });
    expect(await readFile(join(folderPath, 'page.md'), 'utf8')).toBe('new');
    expect(await readdir(folderPath)).toEqual(['page.md']);
  });

  it('answers an error with the code and the fix of the caller for a file that stands there, and keeps it', async () =>
  {
    const filePath = join(await createTemporaryFolder(), 'page.md');

    await writeFile(filePath, 'kept');

    expect(await save(filePath, false)).toEqual({
      success: false,
      error: {
        code: 'docs-exists',
        message: `${filePath} already exists, and bell docs never replaces a file unasked.`,
        fix: 'Move it.',
      },
    });
    expect(await readFile(filePath, 'utf8')).toBe('kept');
  });

  it('replaces a file that stands there where the caller says so', async () =>
  {
    const filePath = join(await createTemporaryFolder(), 'page.md');

    await writeFile(filePath, 'kept');

    expect(await save(filePath, true)).toEqual({ success: true, value: null });
    expect(await readFile(filePath, 'utf8')).toBe('new');
  });

  it('answers the error of the file system where the folder is missing', async () =>
  {
    const filePath = join(await createTemporaryFolder(), 'missing', 'page.md');

    expect(await save(filePath, false)).toMatchObject({ success: false, error: { code: 'file-system-failed' } });
  });
});
