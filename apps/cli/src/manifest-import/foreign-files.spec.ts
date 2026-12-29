import { symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { specManifestFields } from '@rattlebell/contract/manifest.fixtures';
import { describe, expect, it } from 'vitest';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { createTemporaryFolderOfFiles } from '../testing/temporary-folder.ts';
import { loadForeignFiles, probeForeignFolder, probeForeignPackage } from './foreign-files.ts';
import { buildForeignPackage } from './foreign/package.fixtures.ts';

describe('loadForeignFiles', () =>
{
  it('takes the first name that stands as a regular file and names the others', async () =>
  {
    const cwd = await createTemporaryFolderOfFiles({
      'Rattle.json': '{}',
      'rattle.toml': 'x = 1',
      'BUILD/output.txt': '',
    });

    await writeFile(join(cwd, 'BUILD.bazel'), '');
    await symlink(join(cwd, 'Rattle.json'), join(cwd, 'maraca.toml'));

    const loaded = getSpecValue(await loadForeignFiles({ cwd: cwd, from: null }));

    expect(loaded.files).toEqual([
      { path: 'Rattle.json', text: '{}', currentFolderPath: '' },
      { path: 'rattle.toml', text: 'x = 1', currentFolderPath: '' },
    ]);
    expect(loaded.unreadManifests).toEqual(['BUILD.bazel']);
  });

  it('counts a file it reads as a companion as read', async () =>
  {
    const cwd = await createTemporaryFolderOfFiles({ 'rattlery.json': '{}', 'BUILD.bazel': '' });
    const loaded = getSpecValue(await loadForeignFiles({ cwd: cwd, from: null }));

    expect(loaded.files.map((file) => file.path)).toEqual(['rattlery.json', 'BUILD.bazel']);
    expect(loaded.unreadManifests).toEqual([]);
  });

  it('reads no BUILD beside a BUILD.bazel and names it as not read', async () =>
  {
    const cwd = await createTemporaryFolderOfFiles({
      'rattlery.json': '{}',
      'BUILD.bazel': 'rattle_library(name = "new")',
      'BUILD': 'rattle_library(name = "old", deps = ["//x"])',
    });
    const loaded = getSpecValue(await loadForeignFiles({ cwd: cwd, from: null }));

    expect(loaded.files.map((file) => file.path)).toEqual(['rattlery.json', 'BUILD.bazel']);
    expect(loaded.unreadManifests).toEqual(['BUILD']);
  });

  it('loads a file of another folder with the nearest file above it, each path relative to the current folder', async () =>
  {
    const root = await createTemporaryFolderOfFiles({
      'MODULE.bazel': 'module()',
      'lib/BUILD.bazel': '\uFEFFrattle_library()',
      'lib/app/x': '',
    });
    const loaded = getSpecValue(await loadForeignFiles({ cwd: join(root, 'lib/app'), from: '../BUILD.bazel' }));

    expect(loaded.files).toEqual([
      { path: '../BUILD.bazel', text: 'rattle_library()', currentFolderPath: 'app' },
      { path: '../../MODULE.bazel', text: 'module()', currentFolderPath: 'lib/app' },
    ]);
  });

  it.each([
    { from: 'Cargo.toml', problem: 'its name is none' },
    { from: 'BUILD', problem: 'no regular file' },
    { from: 'maraca.toml', problem: 'larger than' },
    { from: 'Seed.toml', problem: 'not UTF-8' },
  ])('refuses $from', async ({ from, problem }) =>
  {
    const cwd = await createTemporaryFolderOfFiles({
      'Cargo.toml': '',
      'BUILD/output.txt': '',
      'maraca.toml': ' '.repeat(1_048_577),
      'Seed.toml': new Uint8Array([0x61, 0xff]),
    });
    const error = getSpecError(await loadForeignFiles({ cwd: cwd, from: from }));

    expect(error.code).toBe('invalid-foreign-manifest');
    expect(error.message).toContain(problem);
  });
});

describe('probeForeignFolder', () =>
{
  it.each([
    {
      path: 'bits',
      probed: { path: '../bits', manifest: { success: true, value: { name: 'acme__demo', version: '1.0.0' } } },
    },
    {
      path: 'broken',
      probed: { path: '../broken', manifest: { success: false, error: { code: 'invalid-manifest' } } },
    },
    {
      path: 'missing',
      probed: { path: '../missing', manifest: { success: false, error: { code: 'manifest-not-found' } } },
    },
    { path: 'app', probed: { path: '', manifest: { success: false, error: { code: 'manifest-not-found' } } } },
  ])('reads the folder $path from the folder of the file that names it', async ({ path, probed }) =>
  {
    const root = await createTemporaryFolderOfFiles({
      'app/src/main.rt': '',
      'bits/rattlebell.json': JSON.stringify(specManifestFields),
      'broken/rattlebell.json': '{',
    });

    expect(await probeForeignFolder(join(root, 'app'), { file: '../Rattle.json', path: path })).toMatchObject(probed);
  });
});

describe('probeForeignPackage', () =>
{
  it('finds the root files that stand and the folder of each other crate', async () =>
  {
    const cwd = await createTemporaryFolderOfFiles({ 'src/main.rt': '', 'src/lib.rt/x': '', 'lib.rt': '' });
    const foreignPackage = buildForeignPackage({
      root: { kind: 'sought', paths: ['src/lib.rt', 'lib.rt'] },
      otherCrates: [{ crateName: 'util', folder: { file: '../Rattle.json', path: 'crates/util' } }],
    });
    const facts = getSpecValue(await probeForeignPackage(cwd, foreignPackage));

    expect(facts.standingRootPaths).toEqual(['lib.rt', 'src/main.rt']);
    expect(facts.otherCrates).toEqual([{ crateName: 'util', path: '../crates/util' }]);
  });

  it.each([
    { path: './src/float.rt', standing: ['src/float.rt'] },
    { path: 'src/missing.rt', standing: [] },
    { path: 'src/float.rt/head.rt', standing: [] },
    { path: 'src/\0.rt', standing: [] },
    { path: `${'a'.repeat(300)}.rt`, standing: [] },
    { path: '../outside.rt', standing: [] },
  ])('looks whether the named root $path stands', async ({ path, standing }) =>
  {
    const root = await createTemporaryFolderOfFiles({ 'app/src/float.rt': '', 'outside.rt': '' });
    const foreignPackage = buildForeignPackage({ root: { kind: 'named', path: path } });
    const facts = getSpecValue(await probeForeignPackage(join(root, 'app'), foreignPackage));

    expect(facts.standingRootPaths).toEqual(standing);
  });
});
