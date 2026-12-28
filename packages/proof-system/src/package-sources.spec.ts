import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { describe, expect, it } from 'vitest';

import { findSourceFolderFilePaths, loadPackageSourcePaths } from './package-sources.ts';

const createSpecPackage = async (relativePaths: string[]): Promise<string> =>
{
  const folderPath = await createTemporaryFolder();

  for (const relativePath of relativePaths)
  {
    await mkdir(dirname(join(folderPath, relativePath)), { recursive: true });
    await writeFile(join(folderPath, relativePath), '');
  }

  return folderPath;
};

describe('findSourceFolderFilePaths', () =>
{
  it('finds the files of any kind below the four folders alone', async () =>
  {
    const folderPath = await createSpecPackage([
      'src/lib.rt',
      'src/texts/.banner',
      'src/.cache/lib.rt',
      'specs/Lib.antt',
      'lemmas/notes.txt',
      'proofs/deep/Lib.antt',
      'target/lib.rt',
      'bins/serve/src/main.rt',
      'build.rt',
    ]);

    expect((await findSourceFolderFilePaths(folderPath)).toSorted()).toEqual([
      'lemmas/notes.txt',
      'proofs/deep/Lib.antt',
      'specs/Lib.antt',
      'src/lib.rt',
      'src/texts/.banner',
    ]);
  });
});

describe('loadPackageSourcePaths', () =>
{
  it('answers the sources of the package and of each folder below bins, in the order of their paths', async () =>
  {
    const folderPath = await createSpecPackage([
      'src/main.rs',
      'src/lib.rt',
      'src/Zero.rt',
      'specs/Lib.antt',
      'lemmas/Lib.antt',
      'proofs/deep/Lib.antt',
      'bins/serve/src/main.rt',
      'bins/serve/proofs/Main.antt',
      'bins/Not a program/src/part.rt',
    ]);

    expect(await loadPackageSourcePaths(folderPath)).toEqual([
      'bins/Not a program/src/part.rt',
      'bins/serve/proofs/Main.antt',
      'bins/serve/src/main.rt',
      'lemmas/Lib.antt',
      'proofs/deep/Lib.antt',
      'specs/Lib.antt',
      'src/Zero.rt',
      'src/lib.rt',
      'src/main.rs',
    ]);
  });

  it('leaves out other extensions, names that start with a dot, and files outside the folders', async () =>
  {
    const folderPath = await createSpecPackage([
      'src/lib.rt',
      'src/notes.md',
      'src/.draft.rt',
      'src/.cache/lib.rt',
      'proofs/.Draft.antt',
      'bins/.draft/src/main.rt',
      'bins/main.rt',
      'target/lib.rt',
      'build.rt',
    ]);

    expect(await loadPackageSourcePaths(folderPath)).toEqual(['src/lib.rt']);
  });

  it('follows no link to a file or to a folder', async () =>
  {
    const outsideFolderPath = await createSpecPackage(['secret.rt', 'src/main.rt']);
    const folderPath = await createSpecPackage(['src/lib.rt', 'bins/serve/src/main.rt']);

    await symlink(join(outsideFolderPath, 'secret.rt'), join(folderPath, 'src', 'secret.rt'));
    await symlink(outsideFolderPath, join(folderPath, 'src', 'secrets'));
    await symlink(outsideFolderPath, join(folderPath, 'specs'));
    await symlink(outsideFolderPath, join(folderPath, 'bins', 'linked'));

    expect(await loadPackageSourcePaths(folderPath)).toEqual(['bins/serve/src/main.rt', 'src/lib.rt']);
  });

  it('follows no link in place of bins', async () =>
  {
    const outsideFolderPath = await createSpecPackage(['serve/src/main.rt']);
    const folderPath = await createSpecPackage(['src/lib.rt']);

    await symlink(outsideFolderPath, join(folderPath, 'bins'));

    expect(await loadPackageSourcePaths(folderPath)).toEqual(['src/lib.rt']);
  });
});
