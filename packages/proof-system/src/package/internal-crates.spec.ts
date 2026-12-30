import type { PackageRules } from './rules.ts';

import { symlink } from 'node:fs/promises';
import { join } from 'node:path';

import { packageNameSchema } from '@rattlebell/contract/names';
import { describe, expect, it } from 'vitest';

import { createSpecPackage } from '../spec-package.fixtures.ts';
import { loadInternalCrateFolders } from './internal-crates.ts';
import { checkedRules, dependencyRules, packedRules, projectRules } from './rules.ts';

const loadSpecFolders = (
  folderPath: string,
  rules: PackageRules = projectRules,
): ReturnType<typeof loadInternalCrateFolders> =>
{
  return loadInternalCrateFolders({
    packageName: packageNameSchema.parse('acme__http'),
    packageFolderPath: folderPath,
    rules: rules,
  });
};

describe('loadInternalCrateFolders', () =>
{
  it('finds an internal crate in each folder below crates, named after the package and the folder', async () =>
  {
    const folderPath = await createSpecPackage([
      'src/lib.rt',
      'crates/README.md',
      'crates/.draft/src/lib.rt',
      'crates/wire_format/src/lib.rs',
      'crates/codec/src/lib.rt',
      'crates/codec/src/frame.rt',
      'crates/codec/proofs/Frame.antt',
    ]);

    expect(await loadSpecFolders(folderPath)).toEqual({
      found: [
        { name: 'acme__http___codec', folderPath: 'crates/codec', rootFilePath: 'src/lib.rt' },
        { name: 'acme__http___wire_format', folderPath: 'crates/wire_format', rootFilePath: 'src/lib.rs' },
      ],
      faults: [],
    });
  });

  it('finds none in a package without the folder', async () =>
  {
    expect(await loadSpecFolders(await createSpecPackage(['src/lib.rt']))).toEqual({ found: [], faults: [] });
  });

  // Each would otherwise be left out in silence, and the package read as proved with it.
  it.each([
    {
      title: 'a folder without a root file',
      paths: ['crates/codec/lib.rt'],
      fault: 'the folder "crates/codec" holds no regular file at src/lib.rt or src/lib.rs, so it is no internal crate',
    },
    {
      title: 'a folder with two root files',
      paths: ['crates/codec/src/lib.rt', 'crates/codec/src/lib.rs'],
      fault: 'the folder "crates/codec" holds src/lib.rt and src/lib.rs, and each internal crate has one root file',
    },
    {
      title: 'a program',
      paths: ['crates/codec/src/lib.rt', 'crates/codec/src/main.rs'],
      fault:
        'the folder "crates/codec" holds src/main.rs, and an internal crate is a library, so a program belongs in a folder below bins/',
    },
    {
      title: 'a crate with programs of its own',
      paths: ['crates/codec/src/lib.rt', 'crates/codec/bins/dump/src/main.rt'],
      fault: 'the folder "crates/codec" holds a folder bins, and only a package has programs and internal crates',
    },
    {
      title: 'a crate with internal crates of its own',
      paths: ['crates/codec/src/lib.rt', 'crates/codec/crates/bits/src/lib.rt'],
      fault: 'the folder "crates/codec" holds a folder crates, and only a package has programs and internal crates',
    },
    {
      title: 'a folder whose name is none of a crate',
      paths: ['crates/Wire-format/src/lib.rt'],
      fault:
        'the folder "crates/Wire-format" names no internal crate: a name is lower-case letters and digits in segments joined by single underscores, at most 64 characters',
    },
    {
      title: 'code beside the folders',
      paths: ['crates/codec.rt'],
      fault:
        '"crates/codec.rt" belongs to no internal crate, since each one is a folder, such as crates/codec with src/lib.rt',
    },
    {
      title: 'a proof beside the folders',
      paths: ['crates/Codec.antt'],
      fault:
        '"crates/Codec.antt" belongs to no internal crate, since each one is a folder, such as crates/codec with src/lib.rt',
    },
  ])('names $title as a fault', async (testCase) =>
  {
    expect(await loadSpecFolders(await createSpecPackage(testCase.paths))).toEqual({
      found: [],
      faults: [testCase.fault],
    });
  });

  it('follows no link, and names each one as a fault', async () =>
  {
    const outsideFolderPath = await createSpecPackage(['codec/src/lib.rt']);
    const folderPath = await createSpecPackage(['crates/wire/src/lib.rt']);

    await symlink(join(outsideFolderPath, 'codec'), join(folderPath, 'crates', 'codec'));

    expect(await loadSpecFolders(folderPath)).toEqual({
      found: [{ name: 'acme__http___wire', folderPath: 'crates/wire', rootFilePath: 'src/lib.rt' }],
      faults: ['"crates/codec" is a link, and no build and no proof follows one'],
    });
  });

  it('takes a package of its own for no internal crate, and refuses it in a published package', async () =>
  {
    const folderPath = await createSpecPackage(['crates/codec/rattlebell.json', 'crates/codec/src/lib.rt']);

    expect(await loadSpecFolders(folderPath, projectRules)).toEqual({ found: [], faults: [] });
    expect(await loadSpecFolders(folderPath, packedRules)).toEqual({ found: [], faults: [] });
    expect(await loadSpecFolders(folderPath, checkedRules)).toEqual({
      found: [],
      faults: [
        'the folder "crates/codec" holds a rattlebell.json, so it is a package of its own and no part of this one',
      ],
    });
  });

  it('holds the name of a crate to 64 characters, and reads up to 128 of a package from elsewhere', async () =>
  {
    const folderName = 'a'.repeat(55);
    const crateName = `acme__http___${folderName}`;
    const folderPath = await createSpecPackage([`crates/${folderName}/src/lib.rt`]);
    const refused = {
      found: [],
      faults: [
        `the folder "crates/${folderName}" names the crate ${crateName}, which has 68 characters, and at most 64 are allowed`,
      ],
    };
    const accepted = {
      found: [{ name: crateName, folderPath: `crates/${folderName}`, rootFilePath: 'src/lib.rt' }],
      faults: [],
    };

    expect(await loadSpecFolders(folderPath, projectRules)).toEqual(refused);
    expect(await loadSpecFolders(folderPath, packedRules)).toEqual(refused);
    expect(await loadSpecFolders(folderPath, dependencyRules)).toEqual(accepted);
    expect(await loadSpecFolders(folderPath, checkedRules)).toEqual(accepted);
  });

  it('holds a package to 32 internal crates where it is packed or checked, and nowhere else', async () =>
  {
    const folderPath = await createSpecPackage(Array.from({ length: 33 }, (_, i) => `crates/part${i}/src/lib.rt`));
    const refused = { found: [], faults: ['the package has 33 internal crates, and at most 32 are allowed'] };

    expect((await loadSpecFolders(folderPath, projectRules)).found).toHaveLength(33);
    expect((await loadSpecFolders(folderPath, dependencyRules)).found).toHaveLength(33);
    expect(await loadSpecFolders(folderPath, packedRules)).toEqual(refused);
    expect(await loadSpecFolders(folderPath, checkedRules)).toEqual(refused);
  });
});
