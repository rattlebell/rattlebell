import { symlink } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { buildEntryFault, loadFolderEntries, loadPackageEntries } from './package-entries.ts';
import { createSpecPackage } from './spec-package.fixtures.ts';

describe('loadFolderEntries', () =>
{
  it('answers each entry below the folder, but none with a dot name', async () =>
  {
    const folderPath = await createSpecPackage(['bins/README.md', 'bins/.draft/notes.md', 'bins/Not a program/a.rt']);
    const entries = await loadFolderEntries(folderPath, 'bins');

    expect(entries === 'linked' ? entries : entries.map((entry) => entry.name).toSorted()).toEqual([
      'Not a program',
      'README.md',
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

    expect(await loadFolderEntries(folderPath, 'bins')).toBe('linked');
  });
});

describe('loadPackageEntries', () =>
{
  it('collects what is found and what is a fault, in the order of the names, and leaves out the rest', async () =>
  {
    const folderPath = await createSpecPackage(['parts/c-found', 'parts/a-found', 'parts/b-fault', 'parts/notes']);

    await symlink('nowhere', join(folderPath, 'parts', 'd-link'));

    const entries = await loadPackageEntries({
      packageFolderPath: folderPath,
      folderName: 'parts',
      linkClause: 'nothing follows one',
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
});
