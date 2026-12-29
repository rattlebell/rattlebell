import { mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { createPackageFile, findLinkedSourcePath } from './package-files.ts';

const createSpecFile = (packageFolderPath: string): ReturnType<typeof createPackageFile> =>
{
  return createPackageFile({ packageFolderPath: packageFolderPath, path: 'docs/notes/a.md', content: 'new' });
};

describe('createPackageFile', () =>
{
  it('writes the file with the folders on its way', async () =>
  {
    const folderPath = await createTemporaryFolder();

    expect(getSpecValue(await createSpecFile(folderPath))).toEqual({ kind: 'created' });
    expect(await readFile(join(folderPath, 'docs/notes/a.md'), 'utf8')).toBe('new');
    expect(await readdir(join(folderPath, 'docs/notes'))).toEqual(['a.md']);
  });

  it('leaves a file that stands there as it is', async () =>
  {
    const folderPath = await createTemporaryFolder();

    await mkdir(join(folderPath, 'docs/notes'), { recursive: true });
    await writeFile(join(folderPath, 'docs/notes/a.md'), 'old');

    expect(getSpecValue(await createSpecFile(folderPath))).toEqual({ kind: 'exists' });
    expect(await readFile(join(folderPath, 'docs/notes/a.md'), 'utf8')).toBe('old');
  });

  it('writes nothing through a link and names the link', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const elsewherePath = await createTemporaryFolder();

    await mkdir(join(folderPath, 'docs'));
    await symlink(elsewherePath, join(folderPath, 'docs/notes'));

    expect(getSpecValue(await createSpecFile(folderPath))).toEqual({ kind: 'linked', linkedPath: 'docs/notes' });
    expect(await readdir(elsewherePath)).toEqual([]);
  });

  it('answers file-system-failed where a file stands in the place of a folder', async () =>
  {
    const folderPath = await createTemporaryFolder();

    await writeFile(join(folderPath, 'docs'), 'a file');

    expect(getSpecError(await createSpecFile(folderPath)).code).toBe('file-system-failed');
  });
});

describe('findLinkedSourcePath', () =>
{
  it('names a link whose target is gone, and null where no entry is a link', async () =>
  {
    const folderPath = await createTemporaryFolder();

    await mkdir(join(folderPath, 'proofs'));
    await symlink('nowhere', join(folderPath, 'proofs/Lib.antt'));

    expect(getSpecValue(await findLinkedSourcePath(folderPath, 'proofs/Lib.antt'))).toBe('proofs/Lib.antt');
    expect(getSpecValue(await findLinkedSourcePath(folderPath, 'proofs/Other.antt'))).toBeNull();
  });

  it('finds no link below a missing folder, nor under a name longer than the file system takes', async () =>
  {
    const folderPath = await createTemporaryFolder();

    expect(getSpecValue(await findLinkedSourcePath(folderPath, `src${'/a'.repeat(100_000)}`))).toBeNull();
    expect(getSpecValue(await findLinkedSourcePath(folderPath, `${'a'.repeat(300)}/lib.rt`))).toBeNull();
  });
});
