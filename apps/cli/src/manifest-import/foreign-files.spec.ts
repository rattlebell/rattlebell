import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { specManifestFields } from '@rattlebell/contract/manifest.fixtures';
import { describe, expect, it } from 'vitest';

import type { ForeignDependency, ForeignPackage } from './foreign-package.ts';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { loadForeignFiles, probeForeignPackage } from './foreign-files.ts';

const createSpecFolder = async (files: Record<string, string | Uint8Array>): Promise<string> =>
{
  const folderPath = await createTemporaryFolder();

  for (const [path, content] of Object.entries(files))
  {
    await mkdir(dirname(join(folderPath, path)), { recursive: true });
    await writeFile(join(folderPath, path), content);
  }

  return folderPath;
};

describe('loadForeignFiles', () =>
{
  it('takes the first name that stands as a regular file and names the others', async () =>
  {
    const cwd = await createSpecFolder({ 'Rattle.json': '{}', 'rattle.toml': 'x = 1', 'BUILD/output.txt': '' });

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
    const cwd = await createSpecFolder({ 'rattlery.json': '{}', 'BUILD.bazel': '' });
    const loaded = getSpecValue(await loadForeignFiles({ cwd: cwd, from: null }));

    expect(loaded.files.map((file) => file.path)).toEqual(['rattlery.json', 'BUILD.bazel']);
    expect(loaded.unreadManifests).toEqual([]);
  });

  it('loads a file of another folder with the nearest file above it, each path relative to the current folder', async () =>
  {
    const root = await createSpecFolder({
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
    const cwd = await createSpecFolder({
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

const buildPathDependency = (path: string): ForeignDependency =>
{
  return {
    crateName: 'bits',
    requirement: null,
    range: null,
    source: { kind: 'path', folder: { file: '../Rattle.json', path: path } },
  };
};

describe('probeForeignPackage', () =>
{
  it('reads the root files and each folder, from the folder of the file that names it', async () =>
  {
    const root = await createSpecFolder({
      'app/src/main.rt': '',
      'app/src/lib.rt/x': '',
      'app/lib.rt': '',
      'bits/rattlebell.json': JSON.stringify(specManifestFields),
      'broken/rattlebell.json': '{',
    });
    const dependencies = ['bits', 'broken', 'missing', 'app'].map(buildPathDependency);
    const foreignPackage: ForeignPackage = {
      tool: 'cargo-rattle',
      crateName: 'app',
      version: null,
      description: null,
      license: null,
      repository: null,
      readme: null,
      keywords: [],
      root: { kind: 'sought', paths: ['src/lib.rt', 'lib.rt'] },
      dependencies: dependencies,
      libraryCrateNames: [],
      otherCrates: [{ crateName: 'util', folder: { file: '../Rattle.json', path: 'crates/util' } }],
      foreignKeys: [],
      unreadParts: [],
      decisions: [],
    };
    const facts = getSpecValue(await probeForeignPackage(join(root, 'app'), foreignPackage));

    expect(facts.standingRootPaths).toEqual(['lib.rt', 'src/main.rt']);
    expect(facts.otherCrates).toEqual([{ crateName: 'util', path: '../crates/util' }]);
    expect(dependencies.map((dependency) => facts.probedFolders.get(dependency))).toMatchObject([
      { path: '../bits', pathPackage: { kind: 'found', name: 'acme__demo', version: '1.0.0' } },
      { path: '../broken', pathPackage: { kind: 'invalid', error: { code: 'invalid-manifest' } } },
      { path: '../missing', pathPackage: { kind: 'absent' } },
      { path: '', pathPackage: { kind: 'absent' } },
    ]);
  });
});
