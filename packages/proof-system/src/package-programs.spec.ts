import { symlink } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { loadPackagePrograms, loadProgramEntries, noPackagePrograms } from './package-programs.ts';
import { createSpecPackage } from './spec-package.fixtures.ts';

describe('loadProgramEntries', () =>
{
  it('answers each entry below bins, but none with a dot name', async () =>
  {
    const folderPath = await createSpecPackage(['bins/README.md', 'bins/.draft/notes.md', 'bins/Not a program/a.rt']);
    const entries = await loadProgramEntries(folderPath);

    expect(entries === 'linked' ? entries : entries.map((entry) => entry.name).toSorted()).toEqual([
      'Not a program',
      'README.md',
    ]);
  });

  it.each([
    { title: 'is missing', paths: ['src/lib.rt'] },
    { title: 'is a file', paths: ['bins'] },
  ])('answers none where bins $title', async ({ paths }) =>
  {
    expect(await loadProgramEntries(await createSpecPackage(paths))).toEqual([]);
  });

  it('follows no link in place of bins', async () =>
  {
    const folderPath = await createSpecPackage([]);

    await symlink(await createSpecPackage(['serve/src/main.rt']), join(folderPath, 'bins'));

    expect(await loadProgramEntries(folderPath)).toBe('linked');
  });
});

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

  // A terminal shows the faults, and the raw characters would steer it or reorder the text.
  it('writes each control and each direction character of a name as its escape', async () =>
  {
    const folderPath = await createSpecPackage([
      'bins/a\u009B2J\u202Eb/src/main.rt',
      'bins/c\u009B2J\u202E\u007Fd.rt',
    ]);

    await symlink('nowhere', join(folderPath, 'bins', 'e\u009B2J\u202Ef'));

    const { found, faults } = await loadPackagePrograms(folderPath);

    expect(found).toEqual([]);
    expect(faults).toEqual([
      expect.stringContaining(String.raw`the folder "bins/a\u009b2J\u202eb" names no program`),
      expect.stringContaining(String.raw`"bins/c\u009b2J\u202e\u007fd.rt" belongs to no program`),
      expect.stringContaining(String.raw`"bins/e\u009b2J\u202ef" is a link`),
    ]);
    expect(faults.join('')).not.toMatch(/[\p{Cc}\P{ASCII}]/u);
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
