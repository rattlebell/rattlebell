import { symlink } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { loadPackageTestFiles } from './package-tests.ts';
import { createSpecPackage } from './spec-package.fixtures.ts';

describe('loadPackageTestFiles', () =>
{
  it('finds each file of Rattle and each folder with a root file directly below tests, in the order of their names', async () =>
  {
    const folderPath = await createSpecPackage([
      'src/lib.rt',
      'tests/volume.rt',
      'tests/Upper-Case.rs',
      'tests/large/main.rt',
      'tests/large/data.rt',
      'tests/common/mod.rt',
      'tests/data.txt',
      'tests/goals.antt',
      'tests/.draft.rt',
      'tests/.drafts/main.rt',
      'bins/serve/src/main.rt',
      'bins/serve/tests/serve.rt',
    ]);

    expect(await loadPackageTestFiles(folderPath)).toEqual({ found: ['Upper-Case', 'large', 'volume'], faults: [] });
  });

  it('finds none in a package without the folder', async () =>
  {
    expect(await loadPackageTestFiles(await createSpecPackage(['src/lib.rt', 'src/tests/volume.rt']))).toEqual({
      found: [],
      faults: [],
    });
  });

  // Each would otherwise be left out in silence, or end the run with an error of the tool.
  it.each([
    {
      title: 'a name with a character no test file has',
      paths: ['tests/größe.rt'],
      fault:
        '"tests/gr\\u00f6\\u00dfe.rt" names no test file: a name is ASCII letters, digits, "_", "-", and ".", starts with a letter, a digit, or "_", and has at most 128 characters',
    },
    {
      title: 'a name that reads as an option',
      paths: ['tests/--nocapture.rt'],
      fault:
        '"tests/--nocapture.rt" names no test file: a name is ASCII letters, digits, "_", "-", and ".", starts with a letter, a digit, or "_", and has at most 128 characters',
    },
    {
      title: 'a folder with two root files',
      paths: ['tests/large/main.rt', 'tests/large/main.rs'],
      fault: 'the folder "tests/large" holds main.rt and main.rs, and a test program has one root file',
    },
  ])('names $title as a fault', async (testCase) =>
  {
    expect(await loadPackageTestFiles(await createSpecPackage(testCase.paths))).toEqual({
      found: [],
      faults: [testCase.fault],
    });
  });

  it('names two files of one name as a fault', async () =>
  {
    const folderPath = await createSpecPackage(['tests/volume.rs', 'tests/volume.rt', 'tests/volume/main.rt']);

    expect(await loadPackageTestFiles(folderPath)).toEqual({
      found: ['volume'],
      faults: [
        '"tests/volume/main.rt" and "tests/volume.rs" are both the test file volume, and each needs a name of its own',
        '"tests/volume/main.rt" and "tests/volume.rt" are both the test file volume, and each needs a name of its own',
      ],
    });
  });

  it('follows no link, and names each one as a fault', async () =>
  {
    const outsideFolderPath = await createSpecPackage(['volume.rt']);
    const folderPath = await createSpecPackage(['tests/large/data.rt']);
    const linkedFolderPath = await createSpecPackage([]);

    await symlink(join(outsideFolderPath, 'volume.rt'), join(folderPath, 'tests', 'volume.rt'));
    await symlink(join(outsideFolderPath, 'volume.rt'), join(folderPath, 'tests', 'large', 'main.rt'));
    await symlink(outsideFolderPath, join(linkedFolderPath, 'tests'));

    expect(await loadPackageTestFiles(folderPath)).toEqual({
      found: [],
      faults: [
        '"tests/large/main.rt" is a link, and no test run follows one',
        '"tests/volume.rt" is a link, and no test run follows one',
      ],
    });
    expect(await loadPackageTestFiles(linkedFolderPath)).toEqual({
      found: [],
      faults: ['tests is a link, and no test run follows one'],
    });
  });
});
