import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { createTemporaryFolder, createTemporaryFolderOfFiles } from '../testing/temporary-folder.ts';
import { copySourceFiles } from './source-files.ts';

describe('copySourceFiles', () =>
{
  it('copies the source folders of the package and of its programs, and nothing else', async () =>
  {
    const fromFolderPath = await createTemporaryFolderOfFiles({
      'rattlebell.json': '{}\n',
      'src/lib.rt': '// lib\n',
      'src/table.txt': 'a table\n',
      'proofs/lib.txt': 'a proof\n',
      'bins/admin/src/main.rt': '// admin\n',
      '.rattlebell/crates/json/src/lib.rt': '// json\n',
    });
    const toFolderPath = join(await createTemporaryFolder(), 'copy');

    getSpecValue(await copySourceFiles({ fromFolderPath: fromFolderPath, toFolderPath: toFolderPath }));

    expect((await readdir(toFolderPath)).toSorted()).toEqual(['bins', 'proofs', 'src']);
    expect((await readdir(join(toFolderPath, 'src'))).toSorted()).toEqual(['lib.rt', 'table.txt']);
    expect(await readFile(join(toFolderPath, 'proofs/lib.txt'), 'utf8')).toBe('a proof\n');
    expect(await readFile(join(toFolderPath, 'bins/admin/src/main.rt'), 'utf8')).toBe('// admin\n');
  });

  it('names the folder it could not read', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const fromFolderPath = join(folderPath, 'gone');

    const error = getSpecError(
      await copySourceFiles({ fromFolderPath: fromFolderPath, toFolderPath: join(folderPath, 'copy') }),
    );

    expect(error.code).toBe('file-system-failed');
    expect(error.message).toContain(`could not copy the sources of ${fromFolderPath}`);
  });
});
