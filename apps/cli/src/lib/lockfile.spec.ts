import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { LockedCompilerToolchain } from '@rattlebell/contract/lockfile';
import type { ProjectManifest } from '@rattlebell/contract/manifest';

import {
  buildSpecFoundationCompiler,
  SPEC_FOUNDATION_VERSION,
  SPEC_PIN,
} from '@rattlebell/contract/compilers.fixtures';
import { lockfileFormat2Schema } from '@rattlebell/contract/lockfile';
import { projectManifestSchema } from '@rattlebell/contract/manifest';
import { packageNameSchema } from '@rattlebell/contract/names';
import { UPDATE_FIX } from '@rattlebell/contract/site';

import type { LocalPackage } from '../resolve/resolve.ts';

import { lockToolchains } from '../resolve/toolchain-lock.ts';
import { getSpecError } from '../testing/bell-result.ts';
import { specLockedMacBuild, specLockedRelease } from '../testing/compiler-release.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { loadLockfile, saveLockfile, validateFrozenLockfile } from './lockfile.ts';

const INTEGRITY = 'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=';

const buildManifest = (
  name: string,
  dependencies: Record<string, unknown>,
  overrides: Record<string, string> = {},
): ProjectManifest =>
{
  return projectManifestSchema.parse({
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
  toolchain?: LockedCompilerToolchain | undefined;
  macToolchain?: LockedCompilerToolchain;
  rootManifest?: ProjectManifest;
  locals?: Record<string, LocalPackage>;
}): string | null =>
{
  const locals = params.locals ?? fittingLocals;
  const graph = lockfileFormat2Schema.parse({
    formatVersion: 2,
    overrides: params.lockedOverrides,
    packages: params.packages ?? fittingPackages,
  });
  const error = validateFrozenLockfile({
    lockfile: lockToolchains(graph, {
      toolchain: params.toolchain ?? null,
      macToolchain: params.macToolchain ?? null,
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
  it('reads past a byte order mark and names both lines of a repeated key', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const file = join(folderPath, 'rattlebell.lock');
    await writeFile(file, '\uFEFF{"formatVersion":2, "packages":{}}');
    expect(await loadLockfile(folderPath)).toMatchObject({ success: true, value: { packages: {} } });

    await writeFile(file, '{"formatVersion":2,\r\n"packages":{},\r\n"packages":{}}');
    const outcome = await loadLockfile(folderPath);

    expect(outcome.success ? '' : outcome.error.code).toBe('invalid-lockfile');
    expect(outcome.success ? '' : outcome.error.message).toContain('the key "packages" appears on lines 2 and 3');
  });

  it('answers null when the project has no lockfile', async () =>
  {
    const folderPath = await createTemporaryFolder();

    expect(await loadLockfile(folderPath)).toEqual({ success: true, value: null });
  });

  it('reads back the lockfile saveLockfile wrote', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const lockfile = lockfileFormat2Schema.parse({ formatVersion: 2, packages: fittingPackages });

    expect(await saveLockfile({ projectFolderPath: folderPath, lockfile: lockfile })).toEqual({
      success: true,
      value: null,
    });

    const outcome = await loadLockfile(folderPath);

    expect(outcome.success && outcome.value).toEqual(lockfile);
  });

  it('answers invalid-lockfile naming the path for a file that is not JSON', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const filePath = join(folderPath, 'rattlebell.lock');

    await writeFile(filePath, '{ "formatVersion": 2,');

    const outcome = await loadLockfile(folderPath);

    expect(outcome.success === false && outcome.error.code).toBe('invalid-lockfile');
    expect(outcome.success === false && outcome.error.message).toContain(`${filePath} is not JSON: `);
    expect(outcome.success === false && outcome.error.fix).toContain('git checkout -- rattlebell.lock');
  });

  it('answers invalid-lockfile naming the path and the issue for a file the schema refuses', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const filePath = join(folderPath, 'rattlebell.lock');

    await writeFile(filePath, '{ "formatVersion": 2, "packages": [] }');

    const outcome = await loadLockfile(folderPath);

    expect(outcome.success === false && outcome.error.code).toBe('invalid-lockfile');
    expect(outcome.success === false && outcome.error.message).toContain(filePath);
    expect(outcome.success === false && outcome.error.message).toContain('packages: ');
  });

  it.each([
    {
      title: 'the format of bell before 0.9.0',
      formatVersion: 1,
      messagePart: 'has the format 1, which bell wrote before version 0.9.0',
      fixPart: 'bell install --no-frozen-lockfile',
    },
    {
      title: 'the format of a newer bell',
      formatVersion: 5,
      messagePart: 'has the format 5, written by a newer bell',
      fixPart: UPDATE_FIX,
    },
  ])('answers invalid-lockfile with what to run for $title', async (testCase) =>
  {
    const folderPath = await createTemporaryFolder();
    const filePath = join(folderPath, 'rattlebell.lock');

    await writeFile(filePath, JSON.stringify({ formatVersion: testCase.formatVersion, packages: {} }));

    const error = getSpecError(await loadLockfile(folderPath));

    expect(error.code).toBe('invalid-lockfile');
    expect(error.message).toContain(`${filePath} ${testCase.messagePart}`);
    expect(error.fix).toContain(testCase.fixPart);
  });
});

describe('saveLockfile', () =>
{
  it('writes the same bytes, two-space JSON with a final newline, whatever the order it was given', async () =>
  {
    const sortedFolderPath = await createTemporaryFolder();
    const shuffledFolderPath = await createTemporaryFolder();
    const sortedLockfile = lockfileFormat2Schema.parse({
      formatVersion: 2,
      packages: {
        alpha: { source: 'registry', version: '1.0.0', integrity: INTEGRITY, dependencies: ['beta', 'gamma'] },
        beta: { source: 'path', path: 'vendor/beta', dependencies: [] },
        gamma: { source: 'registry', version: '2.0.0', integrity: INTEGRITY, dependencies: [] },
      },
    });
    const shuffledLockfile = lockfileFormat2Schema.parse({
      packages: {
        gamma: { dependencies: [], integrity: INTEGRITY, version: '2.0.0', source: 'registry' },
        beta: { dependencies: [], path: 'vendor/beta', source: 'path' },
        alpha: { dependencies: ['gamma', 'beta'], integrity: INTEGRITY, version: '1.0.0', source: 'registry' },
      },
      formatVersion: 2,
    });

    await saveLockfile({ projectFolderPath: sortedFolderPath, lockfile: sortedLockfile });
    await saveLockfile({ projectFolderPath: shuffledFolderPath, lockfile: shuffledLockfile });

    const sortedText = await readFile(join(sortedFolderPath, 'rattlebell.lock'), 'utf8');
    const shuffledText = await readFile(join(shuffledFolderPath, 'rattlebell.lock'), 'utf8');

    expect(shuffledText).toBe(sortedText);
    expect(sortedText).toBe(`${JSON.stringify({ formatVersion: 2, packages: sortedLockfile.packages }, null, 2)}\n`);
  });

  it('writes non-empty overrides sorted between formatVersion and packages, and reads them back', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const lockfile = lockfileFormat2Schema.parse({
      formatVersion: 2,
      overrides: { text: '^3.0.0', json: '^2.0.0' },
      packages: fittingPackages,
    });

    await saveLockfile({ projectFolderPath: folderPath, lockfile: lockfile });

    const text = await readFile(join(folderPath, 'rattlebell.lock'), 'utf8');
    const outcome = await loadLockfile(folderPath);

    expect(text).toMatch(/^\{\n {2}"formatVersion": 2,\n {2}"overrides": \{/u);
    expect(text).toContain(`"overrides": {
    "json": "^2.0.0",
    "text": "^3.0.0"
  },`);
    expect(outcome.success && outcome.value).toEqual(lockfile);
  });

  it('writes the toolchain last, its fields in the order of the schema, whatever the order it was given', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const { compiler, compilerIntegrity, buildIntegrity, proofKitIntegrity } = specLockedRelease;
    const shuffledToolchain: LockedCompilerToolchain = {
      proofKitIntegrity: proofKitIntegrity,
      buildIntegrity: buildIntegrity,
      compilerIntegrity: compilerIntegrity,
      compiler: buildSpecFoundationCompiler(),
    };

    await saveLockfile({
      projectFolderPath: folderPath,
      lockfile: { toolchain: shuffledToolchain, packages: {} },
    });

    expect(await readFile(join(folderPath, 'rattlebell.lock'), 'utf8')).toBe(`{
  "formatVersion": 2,
  "packages": {},
  "toolchain": {
    "compiler": {
      "distribution": "rattle-foundation",
      "version": "${compiler.version}",
      "commit": "${compiler.commit}",
      "target": "x86_64-linux"
    },
    "compilerIntegrity": "${compilerIntegrity}",
    "buildIntegrity": "${buildIntegrity}",
    "proofKitIntegrity": "${proofKitIntegrity}"
  }
}
`);
  });

  it('writes the toolchain of a Mac behind the one of the pin, and reads it back', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const lockfile = lockfileFormat2Schema.parse({
      macToolchain: specLockedMacBuild,
      toolchain: specLockedRelease,
      packages: {},
      formatVersion: 3,
    });

    await saveLockfile({ projectFolderPath: folderPath, lockfile: lockfile });

    const text = await readFile(join(folderPath, 'rattlebell.lock'), 'utf8');

    expect(Object.keys(JSON.parse(text) as object)).toEqual(['formatVersion', 'packages', 'toolchain', 'macToolchain']);
    expect(await loadLockfile(folderPath)).toEqual({ success: true, value: lockfile });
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
    const error = validateFrozenLockfile({
      lockfile: null,
      rootManifest: rootManifest,
      locals: {},
    });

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

describe('validateFrozenLockfile with a pinned compiler', () =>
{
  const pinnedRootManifest = { ...rootManifest, rattle: SPEC_PIN };
  const olderToolchain = { ...specLockedRelease, compiler: buildSpecFoundationCompiler('0.1.0-preview.2') };

  it.each([
    { title: 'the toolchain of the pin', toolchain: specLockedRelease },
    { title: 'a toolchain without a proof kit', toolchain: { ...specLockedRelease, proofKitIntegrity: null } },
  ])('answers null for a lockfile that holds $title', (testCase) =>
  {
    expect(validateFittingProjectWith({ rootManifest: pinnedRootManifest, toolchain: testCase.toolchain })).toBeNull();
  });

  it.each([
    {
      title: 'a pin the lockfile holds no toolchain for',
      manifest: pinnedRootManifest,
      toolchain: undefined,
      mismatch: `it locks no toolchain, but rattlebell.json pins ${SPEC_PIN}`,
    },
    {
      title: 'a pin that names another release than the locked one',
      manifest: pinnedRootManifest,
      toolchain: olderToolchain,
      mismatch: `it locks Rattle Foundation 0.1.0-preview.2, but rattlebell.json pins ${SPEC_PIN}`,
    },
    {
      title: 'a locked toolchain without a pin',
      manifest: rootManifest,
      toolchain: olderToolchain,
      mismatch: 'it locks Rattle Foundation 0.1.0-preview.2, but rattlebell.json pins no toolchain',
    },
  ])('answers lockfile-frozen for $title', (testCase) =>
  {
    expect(validateFittingProjectWith({ rootManifest: testCase.manifest, toolchain: testCase.toolchain })).toContain(
      testCase.mismatch,
    );
  });

  it('takes a toolchain of a Mac of the same compiler alone', () =>
  {
    const otherCommit = buildSpecFoundationCompiler(SPEC_FOUNDATION_VERSION, 'b'.repeat(40));
    const lockedForMac = { rootManifest: pinnedRootManifest, macToolchain: specLockedMacBuild };

    expect(validateFittingProjectWith({ ...lockedForMac, toolchain: specLockedRelease })).toBeNull();
    expect(
      validateFittingProjectWith({ ...lockedForMac, toolchain: { ...specLockedRelease, compiler: otherCommit } }),
    ).toContain(
      'it locks Rattle Foundation 0.1.0-preview.3 for macOS on Apple silicon, which is not the compiler its toolchain names',
    );
  });
});

describe('validateFrozenLockfile with unsafeDependencies', () =>
{
  const buildUnsafeManifest = (name: string, unsafeDependencies: Record<string, string>): ProjectManifest =>
  {
    return projectManifestSchema.parse({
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
