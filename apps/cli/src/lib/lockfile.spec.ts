import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { Manifest } from '@rattlebell/contract/manifest';

import { lockfileSchema } from '@rattlebell/contract/lockfile';
import { manifestSchema } from '@rattlebell/contract/manifest';
import { packageNameSchema } from '@rattlebell/contract/names';

import type { LocalPackage } from '../resolve/resolve.ts';

import { SPEC_LOCKED_TOOLCHAIN } from '../testing/project-crates.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { specLockedTestedToolchain } from '../testing/tested-toolchain.ts';
import { loadInstalledLockfile, loadLockfile, saveLockfile, validateFrozenLockfile } from './lockfile.ts';

const INTEGRITY = 'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=';

const buildManifest = (
  name: string,
  dependencies: Record<string, unknown>,
  overrides: Record<string, string> = {},
): Manifest =>
{
  return manifestSchema.parse({
    name: name,
    version: '1.0.0',
    description: `The package ${name}.`,
    license: 'MIT',
    dependencies: dependencies,
    overrides: overrides,
  });
};

const rootManifest = buildManifest('my_app', { json: '^1.2.0', file_path: { path: '../file_path' } });
const fittingLocals = {
  file_path: { manifest: buildManifest('file_path', { text: '~2.0.0' }), path: 'vendor/file_path' },
};
const fittingPackages = {
  json: { source: 'registry', version: '1.4.0', integrity: INTEGRITY, dependencies: [] },
  file_path: { source: 'path', path: 'vendor/file_path', dependencies: ['text'] },
  text: { source: 'registry', version: '2.0.3', integrity: INTEGRITY, dependencies: [] },
};

const validateFittingProjectWith = (params: {
  packages?: Record<string, unknown>;
  lockedOverrides?: Record<string, string>;
  rootManifest?: Manifest;
  locals?: Record<string, LocalPackage>;
}): string | null =>
{
  const locals = params.locals ?? fittingLocals;
  const error = validateFrozenLockfile({
    lockfile: lockfileSchema.parse({
      formatVersion: 1,
      overrides: params.lockedOverrides,
      packages: params.packages ?? fittingPackages,
    }),
    rootManifest: params.rootManifest ?? rootManifest,
    locals: Object.fromEntries(Object.entries(locals).map(([name, local]) => [packageNameSchema.parse(name), local])),
  });

  if (error === null)
  {
    return null;
  }

  expect(error.code).toBe('lockfile-frozen');
  expect(error.fix).toContain('bell install --no-frozen-lockfile');

  return error.message;
};

describe('loadLockfile', () =>
{
  it('answers null when the project has no lockfile', async () =>
  {
    const folderPath = await createTemporaryFolder();

    expect(await loadLockfile(folderPath)).toEqual({ success: true, value: null });
  });

  it('reads back the lockfile saveLockfile wrote', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const lockfile = lockfileSchema.parse({ formatVersion: 1, packages: fittingPackages });

    expect(await saveLockfile({ projectFolderPath: folderPath, lockfile: lockfile })).toEqual({
      success: true,
      value: null,
    });

    const outcome = await loadLockfile(folderPath);

    expect(outcome.success && outcome.value).toEqual(lockfile);
  });

  it('reads back a tested toolchain beside the verified one', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const lockfile = lockfileSchema.parse({
      formatVersion: 1,
      toolchain: SPEC_LOCKED_TOOLCHAIN,
      testedToolchain: specLockedTestedToolchain,
      packages: fittingPackages,
    });

    await saveLockfile({ projectFolderPath: folderPath, lockfile: lockfile });

    const outcome = await loadLockfile(folderPath);

    expect(outcome.success && outcome.value).toEqual(lockfile);
  });

  it('answers invalid-lockfile naming the path for a file that is not JSON', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const filePath = join(folderPath, 'rattlebell.lock');

    await writeFile(filePath, '{ "formatVersion": 1,');

    const outcome = await loadLockfile(folderPath);

    expect(outcome.success === false && outcome.error.code).toBe('invalid-lockfile');
    expect(outcome.success === false && outcome.error.message).toContain(`${filePath} is not JSON: `);
    expect(outcome.success === false && outcome.error.fix).toContain('git checkout -- rattlebell.lock');
  });

  it('answers invalid-lockfile naming the path and the issue for a file the schema refuses', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const filePath = join(folderPath, 'rattlebell.lock');

    await writeFile(filePath, '{ "formatVersion": 2, "packages": {} }');

    const outcome = await loadLockfile(folderPath);

    expect(outcome.success === false && outcome.error.code).toBe('invalid-lockfile');
    expect(outcome.success === false && outcome.error.message).toContain(filePath);
    expect(outcome.success === false && outcome.error.message).toContain('formatVersion: ');
  });
});

describe('loadInstalledLockfile', () =>
{
  it('answers not-installed naming the folder and the command to run again when the project has no lockfile', async () =>
  {
    const folderPath = await createTemporaryFolder();

    expect(await loadInstalledLockfile(folderPath, 'bell why serde')).toEqual({
      success: false,
      error: {
        code: 'not-installed',
        message: `The project folder ${folderPath} holds no rattlebell.lock.`,
        fix: `Run \`bell install\` in ${folderPath}, then run \`bell why serde\` again.`,
      },
    });
  });

  it('answers the lockfile of the project', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const lockfile = lockfileSchema.parse({ formatVersion: 1, packages: fittingPackages });

    await saveLockfile({ projectFolderPath: folderPath, lockfile: lockfile });

    const outcome = await loadInstalledLockfile(folderPath, 'bell build');

    expect(outcome.success && outcome.value).toEqual(lockfile);
  });

  it('passes on invalid-lockfile', async () =>
  {
    const folderPath = await createTemporaryFolder();

    await writeFile(join(folderPath, 'rattlebell.lock'), 'not json');

    const outcome = await loadInstalledLockfile(folderPath, 'bell build');

    expect(outcome.success === false && outcome.error.code).toBe('invalid-lockfile');
  });
});

describe('saveLockfile', () =>
{
  it('writes the same bytes, two-space JSON with a final newline, whatever the order it was given', async () =>
  {
    const sortedFolderPath = await createTemporaryFolder();
    const shuffledFolderPath = await createTemporaryFolder();
    const sortedLockfile = lockfileSchema.parse({
      formatVersion: 1,
      packages: {
        alpha: { source: 'registry', version: '1.0.0', integrity: INTEGRITY, dependencies: ['beta', 'gamma'] },
        beta: { source: 'path', path: 'vendor/beta', dependencies: [] },
        gamma: { source: 'registry', version: '2.0.0', integrity: INTEGRITY, dependencies: [] },
      },
    });
    const shuffledLockfile = lockfileSchema.parse({
      packages: {
        gamma: { dependencies: [], integrity: INTEGRITY, version: '2.0.0', source: 'registry' },
        beta: { dependencies: [], path: 'vendor/beta', source: 'path' },
        alpha: { dependencies: ['gamma', 'beta'], integrity: INTEGRITY, version: '1.0.0', source: 'registry' },
      },
      formatVersion: 1,
    });

    await saveLockfile({ projectFolderPath: sortedFolderPath, lockfile: sortedLockfile });
    await saveLockfile({ projectFolderPath: shuffledFolderPath, lockfile: shuffledLockfile });

    const sortedText = await readFile(join(sortedFolderPath, 'rattlebell.lock'), 'utf8');
    const shuffledText = await readFile(join(shuffledFolderPath, 'rattlebell.lock'), 'utf8');

    expect(shuffledText).toBe(sortedText);
    expect(sortedText).toBe(`${JSON.stringify({ formatVersion: 1, packages: sortedLockfile.packages }, null, 2)}\n`);
  });

  it('writes non-empty overrides sorted between formatVersion and packages, and reads them back', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const lockfile = lockfileSchema.parse({
      formatVersion: 1,
      overrides: { text: '^3.0.0', json: '^2.0.0' },
      packages: fittingPackages,
    });

    await saveLockfile({ projectFolderPath: folderPath, lockfile: lockfile });

    const text = await readFile(join(folderPath, 'rattlebell.lock'), 'utf8');
    const outcome = await loadLockfile(folderPath);

    expect(text).toMatch(/^\{\n {2}"formatVersion": 1,\n {2}"overrides": \{/u);
    expect(text).toContain(`"overrides": {
    "json": "^2.0.0",
    "text": "^3.0.0"
  },`);
    expect(outcome.success && outcome.value).toEqual(lockfile);
  });
});

describe('validateFrozenLockfile', () =>
{
  it('answers null for a lockfile that fits the manifests', () =>
  {
    expect(validateFittingProjectWith({})).toBeNull();
  });

  it('answers lockfile-frozen when the project has no lockfile', () =>
  {
    const error = validateFrozenLockfile({ lockfile: null, rootManifest: rootManifest, locals: {} });

    expect(error?.code).toBe('lockfile-frozen');
    expect(error?.message).toContain('no rattlebell.lock');
  });

  it('answers lockfile-frozen for a dependency without an entry', () =>
  {
    const packages = { file_path: fittingPackages.file_path, text: fittingPackages.text };

    expect(validateFittingProjectWith({ packages: packages })).toContain('json, a dependency of my_app, has no entry');
  });

  it('answers lockfile-frozen for a locked version outside the range', () =>
  {
    const packages = {
      ...fittingPackages,
      json: { source: 'registry', version: '2.0.0', integrity: INTEGRITY, dependencies: [] },
    };

    expect(validateFittingProjectWith({ packages: packages })).toContain(
      'json 2.0.0 does not satisfy ^1.2.0 of my_app',
    );
  });

  it('answers lockfile-frozen for a range dependency locked to a path', () =>
  {
    const packages = { ...fittingPackages, json: { source: 'path', path: 'vendor/json', dependencies: [] } };

    expect(validateFittingProjectWith({ packages: packages })).toContain(
      'json is locked to the path vendor/json, but my_app asks for the range ^1.2.0',
    );
  });

  it('answers lockfile-frozen for a path dependency locked to the registry', () =>
  {
    const packages = {
      ...fittingPackages,
      file_path: { source: 'registry', version: '1.0.0', integrity: INTEGRITY, dependencies: ['text'] },
    };

    expect(validateFittingProjectWith({ packages: packages })).toContain(
      'file_path is locked to 1.0.0 of the registry, but my_app asks for the path ../file_path',
    );
  });

  it('answers lockfile-frozen for a local package that moved', () =>
  {
    const locals = { file_path: { ...fittingLocals.file_path, path: 'libraries/file_path' } };

    expect(validateFittingProjectWith({ locals: locals })).toContain(
      'file_path is locked to the path vendor/file_path, but the local package file_path of my_app is at libraries/file_path',
    );
  });

  it('answers lockfile-frozen for a path entry whose dependencies changed', () =>
  {
    const locals = {
      file_path: { manifest: buildManifest('file_path', { text: '~2.0.0', json: '^1.0.0' }), path: 'vendor/file_path' },
    };

    expect(validateFittingProjectWith({ locals: locals })).toContain(
      'the dependencies of file_path are locked as [text], but its manifest lists [json, text]',
    );
  });

  it('answers lockfile-frozen for an entry no manifest reaches', () =>
  {
    const packages = {
      ...fittingPackages,
      old_thing: { source: 'registry', version: '0.1.0', integrity: INTEGRITY, dependencies: [] },
    };

    expect(validateFittingProjectWith({ packages: packages })).toContain(
      'old_thing is locked but no manifest reaches it',
    );
  });

  it('answers lockfile-frozen for a locked dependency without an entry', () =>
  {
    const packages = {
      ...fittingPackages,
      json: { source: 'registry', version: '1.4.0', integrity: INTEGRITY, dependencies: ['unicode'] },
    };

    expect(validateFittingProjectWith({ packages: packages })).toContain(
      'unicode, a dependency of the locked json, has no entry',
    );
  });

  it('names every mismatch in one message', () =>
  {
    const packages = {
      ...fittingPackages,
      json: { source: 'registry', version: '2.0.0', integrity: INTEGRITY, dependencies: [] },
      old_thing: { source: 'registry', version: '0.1.0', integrity: INTEGRITY, dependencies: [] },
    };
    const message = validateFittingProjectWith({ packages: packages });

    expect(message).toMatch(/^rattlebell\.lock no longer fits the manifests: /u);
    expect(message).toContain('json 2.0.0 does not satisfy ^1.2.0 of my_app');
    expect(message).toContain('old_thing is locked but no manifest reaches it');
  });
});

describe('validateFrozenLockfile with unsafeDependencies', () =>
{
  const buildUnsafeManifest = (name: string, unsafeDependencies: Record<string, string>): Manifest =>
  {
    return manifestSchema.parse({
      name: name,
      version: '1.0.0',
      description: `The package ${name}.`,
      license: 'MIT',
      dependencies: name === 'my_app' ? { file_path: { path: '../file_path' } } : {},
      unsafeDependencies: unsafeDependencies,
    });
  };
  const unsafeRootManifest = buildUnsafeManifest('my_app', { json: '^1.2.0' });
  const unsafeLocals = {
    file_path: { manifest: buildUnsafeManifest('file_path', { text: '~2.0.0' }), path: 'vendor/file_path' },
  };

  it('answers null for a lockfile that fits the unsafeDependencies of the root and of a path dependency', () =>
  {
    expect(validateFittingProjectWith({ rootManifest: unsafeRootManifest, locals: unsafeLocals })).toBeNull();
  });

  it('answers lockfile-frozen for a locked version outside the range of an unsafe dependency', () =>
  {
    const packages = {
      ...fittingPackages,
      json: { source: 'registry', version: '2.0.0', integrity: INTEGRITY, dependencies: [] },
    };

    expect(validateFittingProjectWith({ packages: packages, rootManifest: unsafeRootManifest, locals: unsafeLocals }))
      .toContain('json 2.0.0 does not satisfy ^1.2.0 of my_app');
  });

  it('answers lockfile-frozen for an unsafe dependency of a path dependency its path entry does not list', () =>
  {
    const locals = {
      file_path: {
        manifest: buildUnsafeManifest('file_path', { text: '~2.0.0', yaml: '^1.0.0' }),
        path: 'vendor/file_path',
      },
    };

    expect(validateFittingProjectWith({ rootManifest: unsafeRootManifest, locals: locals })).toContain(
      'the dependencies of file_path are locked as [text], but its manifest lists [text, yaml]',
    );
  });
});

describe('validateFrozenLockfile with overrides', () =>
{
  const overriddenRootManifest = buildManifest(
    'my_app',
    { json: '^1.2.0', file_path: { path: '../file_path' } },
    { text: '^3.0.0', json: '^2.0.0' },
  );
  const overriddenPackages = {
    ...fittingPackages,
    json: { source: 'registry', version: '2.1.0', integrity: INTEGRITY, dependencies: [] },
    text: { source: 'registry', version: '3.0.1', integrity: INTEGRITY, dependencies: [] },
  };

  it('answers null for a lockfile resolved under the overrides of the root, whatever their key order', () =>
  {
    expect(validateFittingProjectWith({
      packages: overriddenPackages,
      lockedOverrides: { json: '^2.0.0', text: '^3.0.0' },
      rootManifest: overriddenRootManifest,
    })).toBeNull();
  });

  it('answers lockfile-frozen after an override was added, naming the override a locked version misses', () =>
  {
    const message = validateFittingProjectWith({ rootManifest: overriddenRootManifest });

    expect(message).toContain(
      'it was resolved under the overrides {}, but rattlebell.json holds the overrides {"json":"^2.0.0","text":"^3.0.0"}',
    );
    expect(message).toContain('json 1.4.0 does not satisfy the override ^2.0.0 of rattlebell.json');
    expect(message).toContain('text 2.0.3 does not satisfy the override ^3.0.0 of rattlebell.json');
  });

  it('answers lockfile-frozen after an override was changed', () =>
  {
    const message = validateFittingProjectWith({
      packages: overriddenPackages,
      lockedOverrides: { json: '^2.1.0', text: '^3.0.0' },
      rootManifest: overriddenRootManifest,
    });

    expect(message).toContain(
      'it was resolved under the overrides {"json":"^2.1.0","text":"^3.0.0"}, but rattlebell.json holds the overrides {"json":"^2.0.0","text":"^3.0.0"}',
    );
  });

  it('answers lockfile-frozen after the override of a transitive name was removed', () =>
  {
    expect(validateFittingProjectWith({ lockedOverrides: { text: '~2.0.0' } })).toContain(
      'it was resolved under the overrides {"text":"~2.0.0"}, but rattlebell.json holds the overrides {}',
    );
  });
});
