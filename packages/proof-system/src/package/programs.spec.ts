import type { PackageRules } from './rules.ts';

import { symlink } from 'node:fs/promises';
import { join } from 'node:path';

import { packageNameSchema } from '@rattlebell/contract/names';
import { describe, expect, it } from 'vitest';

import { createSpecPackage } from '../spec-package.fixtures.ts';
import { loadProgramFolders, noPackagePrograms } from './programs.ts';
import { checkedRules, projectRules } from './rules.ts';

const loadSpecFolders = (
  packageFolderPath: string,
  fields: { rootFilePath?: string; rules?: PackageRules; } = {},
): ReturnType<typeof loadProgramFolders> =>
{
  return loadProgramFolders({
    packageName: packageNameSchema.parse('acme__http'),
    rootFilePath: 'src/lib.rt',
    packageFolderPath: packageFolderPath,
    rules: projectRules,
    ...fields,
  });
};

describe('loadProgramFolders', () =>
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
      'bins/goals.antt',
    ]);

    expect(await loadSpecFolders(folderPath)).toEqual({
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
    const folderPath = await createSpecPackage(['src/lib.rt', 'src/bins/serve/src/main.rt']);

    expect(await loadSpecFolders(folderPath)).toEqual(noPackagePrograms);
  });

  it('takes a package of its own for no program, and refuses it in a published package', async () =>
  {
    const folderPath = await createSpecPackage([
      'bins/migrate/src/main.rt',
      'bins/serve/rattlebell.json',
      'bins/serve/src/main.rt',
    ]);
    const found = [{ name: 'migrate', folderPath: 'bins/migrate', rootFilePath: 'src/main.rt' }];

    expect(await loadSpecFolders(folderPath)).toEqual({ found: found, faults: [] });
    expect(await loadSpecFolders(folderPath, { rules: checkedRules })).toEqual({
      found: found,
      faults: [
        'the folder "bins/serve" holds a rattlebell.json, so it is a package of its own and no part of this one',
      ],
    });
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
      fault: 'the folder "bins/serve" holds src/main.rt and src/main.rs, and each program has one root file',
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
    expect(await loadSpecFolders(await createSpecPackage(testCase.paths))).toEqual({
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

    const { found, faults } = await loadSpecFolders(folderPath);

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

    expect(await loadSpecFolders(folderPath)).toEqual({
      found: [{ name: 'migrate', folderPath: 'bins/migrate', rootFilePath: 'src/main.rt' }],
      faults: [
        '"bins/serve" is a link, and no build and no proof follows one',
        'the folder "bins/watch" holds no regular file at src/main.rt or src/main.rs, so it is no program',
      ],
    });
    expect(await loadSpecFolders(linkedFolderPath)).toEqual({
      found: [],
      faults: ['bins is a link, and no build and no proof follows one'],
    });
  });

  it.each([
    { rootFilePath: 'src/lib.rt', mostBeside: 32 },
    { rootFilePath: 'src/main.rt', mostBeside: 31 },
  ])('takes $mostBeside programs beside $rootFilePath, and none of more', async ({ rootFilePath, mostBeside }) =>
  {
    const loadPrograms = async (count: number): ReturnType<typeof loadProgramFolders> =>
    {
      const programPaths = Array.from({ length: count }, (_, i) => `bins/tool_${i}/src/main.rt`);
      const folderPath = await createSpecPackage([rootFilePath, 'bins/watch.rt', ...programPaths]);

      return loadSpecFolders(folderPath, { rootFilePath: rootFilePath });
    };
    const folderFault = expect.stringContaining('"bins/watch.rt" belongs to no program') as unknown;
    const most = await loadPrograms(mostBeside);

    expect(most.found).toHaveLength(mostBeside);
    expect(most.faults).toEqual([folderFault]);
    expect(await loadPrograms(mostBeside + 1)).toEqual({
      found: [],
      faults: [folderFault, 'the package has 33 programs, and at most 32 are allowed'],
    });
  });

  it.each([
    {
      title: 'a program beside a root program of its name is a fault, behind those of the folders',
      rootFilePath: 'src/main.rt',
      namesakeFaults: ['src/main.rt and bins/http are both the program http, and each needs a name of its own'],
    },
    {
      title: 'a program beside a library of its name is none',
      rootFilePath: 'src/lib.rt',
      namesakeFaults: [],
    },
  ])('says that $title', async ({ rootFilePath, namesakeFaults }) =>
  {
    const folderPath = await createSpecPackage([rootFilePath, 'bins/http/src/main.rt', 'bins/watch.rt']);

    expect(await loadSpecFolders(folderPath, { rootFilePath: rootFilePath })).toEqual({
      found: [{ name: 'http', folderPath: 'bins/http', rootFilePath: 'src/main.rt' }],
      faults: [expect.stringContaining('"bins/watch.rt" belongs to no program'), ...namesakeFaults],
    });
  });
});
