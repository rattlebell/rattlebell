import { readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { describe, expect, it } from 'vitest';

import {
  copyPackageFiles,
  findPackageFilePaths,
  findSourceFolderFilePaths,
  loadPackageSources,
} from './package-sources.ts';
import { createSpecPackage } from './spec-package.fixtures.ts';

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

  it('keeps the files of a folder with a rattlebell.json of its own', async () =>
  {
    const folderPath = await createSpecPackage([
      'src/rattlebell.json',
      'src/main.rt',
      'specs/extra/rattlebell.json',
      'specs/extra/Lib.antt',
    ]);

    expect((await findSourceFolderFilePaths(folderPath)).toSorted()).toEqual([
      'specs/extra/Lib.antt',
      'specs/extra/rattlebell.json',
      'src/main.rt',
      'src/rattlebell.json',
    ]);
  });
});

describe('copyPackageFiles', () =>
{
  it('copies the files of the package and of its programs, of any kind, and nothing beside them', async () =>
  {
    const folderPath = await createSpecPackage([
      'src/lib.rt',
      'src/banner.txt',
      'bins/serve/src/main.rt',
      'bins/serve/README.md',
      'target/lib.rt',
      'build.rt',
    ]);
    const copyPath = join(await createTemporaryFolder(), 'copy');
    const filePaths = await findPackageFilePaths(folderPath);

    await writeFile(join(folderPath, 'src', 'lib.rt'), 'fn main() {}\n');
    await copyPackageFiles({ fromFolderPath: folderPath, toFolderPath: copyPath, filePaths: filePaths });

    expect(filePaths).toEqual(['bins/serve/src/main.rt', 'src/banner.txt', 'src/lib.rt']);
    expect(await findPackageFilePaths(copyPath)).toEqual(filePaths);
    expect(await readFile(join(copyPath, 'src', 'lib.rt'), 'utf8')).toBe('fn main() {}\n');
  });
});

describe('loadPackageSources', () =>
{
  it('answers the sources of the package and of each folder below bins and crates, in the order of their paths', async () =>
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
      'crates/codec/src/lib.rt',
      'crates/codec/specs/Lib.antt',
      'crates/codec/target/lib.rt',
    ]);

    expect(await loadPackageSources(folderPath)).toEqual([
      { path: 'bins/Not a program/src/part.rt', language: 'rattle' },
      { path: 'bins/serve/proofs/Main.antt', language: 'antt' },
      { path: 'bins/serve/src/main.rt', language: 'rattle' },
      { path: 'crates/codec/specs/Lib.antt', language: 'antt' },
      { path: 'crates/codec/src/lib.rt', language: 'rattle' },
      { path: 'lemmas/Lib.antt', language: 'antt' },
      { path: 'proofs/deep/Lib.antt', language: 'antt' },
      { path: 'specs/Lib.antt', language: 'antt' },
      { path: 'src/Zero.rt', language: 'rattle' },
      { path: 'src/lib.rt', language: 'rattle' },
      { path: 'src/main.rs', language: 'rattle' },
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

    expect(await loadPackageSources(folderPath)).toEqual([{ path: 'src/lib.rt', language: 'rattle' }]);
  });

  it.each([
    {
      title: 'a folder below bins or crates',
      paths: [
        'bins/serve/rattlebell.json',
        'bins/serve/src/main.rt',
        'crates/codec/rattlebell.json',
        'crates/codec/src/lib.rt',
      ],
    },
    {
      title: 'the whole of bins or crates',
      paths: ['bins/rattlebell.json', 'bins/serve/src/main.rt', 'crates/rattlebell.json', 'crates/codec/src/lib.rt'],
    },
  ])('leaves out $title that is a package of its own', async ({ paths }) =>
  {
    expect(await loadPackageSources(await createSpecPackage(['src/lib.rt', ...paths]))).toEqual([
      { path: 'src/lib.rt', language: 'rattle' },
    ]);
  });

  it('follows no link to a file or to a folder', async () =>
  {
    const outsideFolderPath = await createSpecPackage(['secret.rt', 'src/main.rt']);
    const folderPath = await createSpecPackage(['src/lib.rt', 'bins/serve/src/main.rt']);

    await symlink(join(outsideFolderPath, 'secret.rt'), join(folderPath, 'src', 'secret.rt'));
    await symlink(outsideFolderPath, join(folderPath, 'src', 'secrets'));
    await symlink(outsideFolderPath, join(folderPath, 'specs'));
    await symlink(outsideFolderPath, join(folderPath, 'bins', 'linked'));

    expect((await loadPackageSources(folderPath)).map((source) => source.path)).toEqual([
      'bins/serve/src/main.rt',
      'src/lib.rt',
    ]);
  });

  it('follows no link in place of bins', async () =>
  {
    const outsideFolderPath = await createSpecPackage(['serve/src/main.rt']);
    const folderPath = await createSpecPackage(['src/lib.rt']);

    await symlink(outsideFolderPath, join(folderPath, 'bins'));

    expect(await loadPackageSources(folderPath)).toEqual([{ path: 'src/lib.rt', language: 'rattle' }]);
  });
});
