import { symlink } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { createSpecPackage } from '../spec-package.fixtures.ts';
import { buildEntryFault, loadFolderEntries, loadOwnFolders, loadPackageEntries } from './entries.ts';

describe('loadFolderEntries', () =>
{
  it('answers what each entry below the folder is, in the order of the names, but none with a dot name', async () =>
  {
    const folderPath = await createSpecPackage([
      'bins/README.md',
      'bins/.draft/notes.md',
      'bins/Not a program/a.rt',
      'bins/serve/rattlebell.json',
      'bins/serve/src/main.rt',
      'bins/migrate/src/rattlebell.json',
    ]);

    await symlink('nowhere', join(folderPath, 'bins', 'watch'));

    expect(await loadFolderEntries(folderPath, 'bins')).toEqual([
      {
        kind: 'folder',
        name: 'Not a program',
        path: 'bins/Not a program',
        entries: [expect.objectContaining({ name: 'a.rt' })],
      },
      { kind: 'file', name: 'README.md', path: 'bins/README.md' },
      {
        kind: 'folder',
        name: 'migrate',
        path: 'bins/migrate',
        entries: [expect.objectContaining({ name: 'src' })],
      },
      { kind: 'nested-package', name: 'serve', path: 'bins/serve' },
      { kind: 'link', name: 'watch', path: 'bins/watch' },
    ]);
  });

  it.each([
    { title: 'is missing', paths: ['src/lib.rt'] },
    { title: 'is a file', paths: ['bins'] },
  ])('answers none where the folder $title', async ({ paths }) =>
  {
    expect(await loadFolderEntries(await createSpecPackage(paths), 'bins')).toEqual([]);
  });

  it('follows no link in place of the folder', async () =>
  {
    const folderPath = await createSpecPackage([]);

    await symlink(await createSpecPackage(['serve/src/main.rt']), join(folderPath, 'bins'));

    expect(await loadFolderEntries(folderPath, 'bins')).toEqual([{ kind: 'link', name: 'bins', path: 'bins' }]);
  });

  it('enters no folder that is a package of its own', async () =>
  {
    const folderPath = await createSpecPackage(['bins/rattlebell.json', 'bins/serve/src/main.rt']);

    expect(await loadFolderEntries(folderPath, 'bins')).toEqual([
      { kind: 'nested-package', name: 'bins', path: 'bins' },
    ]);
  });
});

describe('loadOwnFolders', () =>
{
  it('answers the folders below the folder that are no package of their own', async () =>
  {
    const folderPath = await createSpecPackage([
      'bins/README.md',
      'bins/serve/src/main.rt',
      'bins/watch/rattlebell.json',
      'crates/rattlebell.json',
      'crates/codec/src/lib.rt',
    ]);

    expect(await loadOwnFolders(folderPath, 'bins')).toEqual([expect.objectContaining({ path: 'bins/serve' })]);
    expect(await loadOwnFolders(folderPath, 'crates')).toEqual([]);
  });
});

describe('loadPackageEntries', () =>
{
  it('collects what is found and what is a fault, in the order of the names, and leaves out the rest', async () =>
  {
    const folderPath = await createSpecPackage(['parts/c-found', 'parts/a-found', 'parts/b-fault', 'parts/notes']);

    await symlink('nowhere', join(folderPath, 'parts', 'd-link'));

    const entries = await loadPackageEntries<string>({
      packageFolderPath: folderPath,
      folderName: 'parts',
      linkClause: 'nothing follows one',
      nestedPackages: 'refused',
      readEntry: (entry) =>
      {
        const suffix = entry.name.split('-').at(1);

        if (suffix === 'fault')
        {
          return Promise.resolve(buildEntryFault(`${entry.name} is none`));
        }

        return Promise.resolve(suffix === 'found' ? { kind: 'found', entry: entry.name } : null);
      },
    });

    expect(entries).toEqual({
      found: ['a-found', 'c-found'],
      faults: ['b-fault is none', '"parts/d-link" is a link, and nothing follows one'],
    });
  });

  it.each([
    {
      title: 'a folder below it',
      paths: ['parts/a/src/lib.rt', 'parts/b/rattlebell.json', 'parts/b/src/lib.rt'],
      found: ['parts/a'],
      fault: 'the folder "parts/b" holds a rattlebell.json, so it is a package of its own and no part of this one',
    },
    {
      title: 'the whole folder',
      paths: ['parts/rattlebell.json', 'parts/a/src/lib.rt'],
      found: [],
      fault: 'the folder "parts" holds a rattlebell.json, so it is a package of its own and no part of this one',
    },
  ])('leaves $title alone or refuses it where it is a package of its own, as the reader asks', async (testCase) =>
  {
    const folderPath = await createSpecPackage(testCase.paths);
    const loadEntries = (nestedPackages: 'left-alone' | 'refused') =>
    {
      return loadPackageEntries<string>({
        packageFolderPath: folderPath,
        folderName: 'parts',
        linkClause: 'nothing follows one',
        nestedPackages: nestedPackages,
        readEntry: (entry) => Promise.resolve({ kind: 'found', entry: entry.path }),
      });
    };

    expect(await loadEntries('left-alone')).toEqual({ found: testCase.found, faults: [] });
    expect(await loadEntries('refused')).toEqual({ found: testCase.found, faults: [testCase.fault] });
  });
});
