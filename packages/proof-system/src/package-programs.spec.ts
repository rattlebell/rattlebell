import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { describe, expect, it } from 'vitest';

import { loadPackagePrograms, noPackagePrograms } from './package-programs.ts';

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

describe('loadPackagePrograms', () =>
{
  it('finds a program in each folder below bins, in the order of their names', async () =>
  {
    const folderPath = await createSpecPackage([
      'src/lib.rt',
      'bins/README.md',
      'bins/.draft/notes.md',
      'bins/serve/src/main.rt',
      'bins/serve/src/routes.rt',
      'bins/migrate/src/main.rs',
      'bins/2048/src/main.rt',
    ]);

    expect(await loadPackagePrograms(folderPath)).toEqual({
      found: [
        { name: '2048', folderPath: 'bins/2048', rootFilePath: 'src/main.rt' },
        { name: 'migrate', folderPath: 'bins/migrate', rootFilePath: 'src/main.rs' },
        { name: 'serve', folderPath: 'bins/serve', rootFilePath: 'src/main.rt' },
      ],
      faults: [],
    });
  });

  it('finds none in a package without the folder', async () =>
  {
    expect(await loadPackagePrograms(await createSpecPackage(['src/lib.rt', 'src/bins/serve/src/main.rt'])))
      .toEqual(noPackagePrograms);
  });

  // Each would otherwise be left out in silence, and the package read as proved with it.
  it.each([
    {
      title: 'a folder without a root file',
      paths: ['bins/serve/src/lib.rt'],
      fault: 'the folder "bins/serve" holds no regular file at src/main.rt or src/main.rs, so it is no program',
    },
    {
      title: 'a folder without code',
      paths: ['bins/serve/main.rt'],
      fault: 'the folder "bins/serve" holds no regular file at src/main.rt or src/main.rs, so it is no program',
    },
    {
      title: 'a folder with two root files',
      paths: ['bins/serve/src/main.rt', 'bins/serve/src/main.rs'],
      fault: 'the folder "bins/serve" holds src/main.rt and src/main.rs, and a program has one root file',
    },
    {
      title: 'a folder whose name is none of a program',
      paths: ['bins/Serve-all/src/main.rt'],
      fault:
        'the folder "bins/Serve-all" names no program: a name is lower-case letters and digits in segments joined by single underscores, at most 64 characters',
    },
    {
      title: 'code beside the folders',
      paths: ['bins/serve.rt'],
      fault: '"bins/serve.rt" belongs to no program, since each one is a folder, such as bins/serve with src/main.rt',
    },
  ])('names $title as a fault', async (testCase) =>
  {
    expect(await loadPackagePrograms(await createSpecPackage(testCase.paths))).toEqual({
      found: [],
      faults: [testCase.fault],
    });
  });

  it('follows no link, and names each one as a fault', async () =>
  {
    const outsideFolderPath = await createSpecPackage(['serve/src/main.rt']);
    const folderPath = await createSpecPackage(['bins/migrate/src/main.rt', 'bins/watch/notes.md']);
    const linkedFolderPath = await createSpecPackage([]);

    await symlink(join(outsideFolderPath, 'serve'), join(folderPath, 'bins', 'serve'));
    await symlink(join(outsideFolderPath, 'serve', 'src'), join(folderPath, 'bins', 'watch', 'src'));
    await symlink(outsideFolderPath, join(linkedFolderPath, 'bins'));

    expect(await loadPackagePrograms(folderPath)).toEqual({
      found: [{ name: 'migrate', folderPath: 'bins/migrate', rootFilePath: 'src/main.rt' }],
      faults: [
        '"bins/serve" is a link, and no build and no proof follows one',
        'the folder "bins/watch" holds no regular file at src/main.rt or src/main.rs, so it is no program',
      ],
    });
    expect(await loadPackagePrograms(linkedFolderPath)).toEqual({
      found: [],
      faults: ['bins is a link, and no build and no proof follows one'],
    });
  });
});
