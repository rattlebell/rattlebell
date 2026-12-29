import { projectManifestSchema } from '@rattlebell/contract/manifest';
import { packageNameSchema } from '@rattlebell/contract/names';
import { rangeSchema, versionSchema } from '@rattlebell/contract/versions';
import { describe, expect, it } from 'vitest';

import type { DependencyMatch, RegistryDependency } from './dependency-match.ts';
import type { ForeignDependency, ForeignPackage, ManifestKey } from './foreign/package.ts';
import type { ImportedManifest, ProbedFolder, SettledDependency } from './import-draft.ts';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { buildForeignDependency, buildForeignPackage } from './foreign/package.fixtures.ts';
import { draftImport, parseImportedName, validateDependencyCount } from './import-draft.ts';

const caretRange = rangeSchema.parse('^1.0.0');

const absentManifest: ProbedFolder['manifest'] = {
  success: false,
  error: { code: 'manifest-not-found', message: 'No rattlebell.json stands there.', fix: 'Create it.' },
};

const settleByPath = (
  fields: Partial<Omit<ForeignDependency, 'source'>>,
  folder: ProbedFolder,
): SettledDependency =>
{
  return {
    kind: 'path',
    dependency: {
      ...buildForeignDependency(fields),
      source: { kind: 'path', folder: { file: 'maraca.toml', path: folder.path } },
    },
    folder: folder,
  };
};

const settleByRegistry = (fields: Partial<RegistryDependency>, match: DependencyMatch): SettledDependency =>
{
  return {
    kind: 'registry',
    dependency: { ...buildForeignDependency(), source: { kind: 'unnamed' }, ...fields },
    match: match,
    candidates: [],
  };
};

const draftSpecImport = (
  fields: Partial<ForeignPackage>,
  options: { dependencies?: SettledDependency[]; standingRootPaths?: string[]; } = {},
): ImportedManifest =>
{
  const dependencies = options.dependencies ?? [];
  const foreignPackage = buildForeignPackage({
    dependencies: dependencies.map((settled) => settled.dependency),
    ...fields,
  });
  const drafted = draftImport({
    name: getSpecValue(parseImportedName('maraca.toml', foreignPackage)),
    foreignPackage: foreignPackage,
    readFiles: ['maraca.toml'],
    unreadManifests: [],
    diskFacts: { standingRootPaths: options.standingRootPaths ?? ['src/lib.rt'], otherCrates: [] },
    dependencies: dependencies,
    lookupError: null,
  });

  // What init.ts does with the fields, whatever the file holds.
  expect(projectManifestSchema.parse(drafted.fields)).toMatchObject(drafted.fields);

  return drafted;
};

const listTexts = (drafted: ImportedManifest, key: ManifestKey): string[] =>
{
  return drafted.report.decisions.flatMap((decision) => decision.key === key ? [decision.text] : []);
};

describe('parseImportedName', () =>
{
  it('refuses a crate name that is no package name', () =>
  {
    const error = getSpecError(parseImportedName('maraca.toml', buildForeignPackage({ crateName: 'my-demo' })));

    expect(error.code).toBe('invalid-package-name');
    expect(error.message).toContain('from maraca.toml: its crate has the name "my-demo"');
    expect(error.fix).toContain('Rename the crate');
  });
});

describe('validateDependencyCount', () =>
{
  it('refuses more dependencies than a manifest holds', () =>
  {
    const dependencies = Array.from({ length: 65 }, () => buildForeignDependency());
    const error = getSpecError(
      validateDependencyCount('maraca.toml', buildForeignPackage({ dependencies: dependencies })),
    );

    expect(error.code).toBe('invalid-foreign-manifest');
    expect(error.message).toContain('65 dependencies');
  });
});

describe('draftImport', () =>
{
  it('takes each stated field and leaves nothing to decide', () =>
  {
    const drafted = draftSpecImport({});

    expect(drafted.fields).toEqual({
      name: 'demo',
      version: '1.2.0',
      description: 'A demo.',
      license: 'MIT',
      repository: 'https://github.com/acme/demo',
      readme: 'README.md',
      keywords: ['bits'],
      root: 'src/lib.rt',
      dependencies: {},
    });
    expect(drafted.report.decisions).toEqual([]);
  });

  it.each<{ stated: Partial<ForeignPackage>; key: ManifestKey; value: unknown; text: string; }>([
    { stated: { version: null }, key: 'version', value: '0.1.0', text: 'state no version' },
    { stated: { version: '1.2.0+build.5' }, key: 'version', value: '1.2.0', text: 'build metadata' },
    { stated: { version: '1.2' }, key: 'version', value: '0.1.0', text: '"1.2" is no semantic version' },
    { stated: { description: null }, key: 'description', value: 'The package demo.', text: 'state no description' },
    { stated: { description: '' }, key: 'description', value: 'The package demo.', text: 'state no description' },
    { stated: { description: 'a'.repeat(301) }, key: 'description', value: 'a'.repeat(300), text: 'cut after 300' },
    { stated: { license: null }, key: 'license', value: 'LicenseRef-undecided', text: 'state no license' },
    {
      stated: { license: 'MIT/Apache' },
      key: 'license',
      value: 'LicenseRef-undecided',
      text: '"MIT/Apache" is no SPDX',
    },
    { stated: { repository: 'git@x.test:acme/x' }, key: 'repository', value: null, text: '"git@x.test:acme/x"' },
    { stated: { readme: '../README.md' }, key: 'readme', value: null, text: '"../README.md"' },
    { stated: { readme: '/README.md' }, key: 'readme', value: null, text: '"/README.md"' },
    { stated: { keywords: ['', 'bits'] }, key: 'keywords', value: ['bits'], text: '"" is no keyword' },
    { stated: { root: { kind: 'named', path: '/lib.rt' } }, key: 'root', value: 'src/lib.rt', text: '"/lib.rt"' },
    { stated: { root: { kind: 'named', path: '../a.rt' } }, key: 'root', value: 'src/lib.rt', text: '"../a.rt"' },
    { stated: { root: { kind: 'named', path: 'a\0.rt' } }, key: 'root', value: 'src/lib.rt', text: 'no path inside' },
    {
      stated: { root: { kind: 'named', path: `app/${'./'.repeat(2)}/x/../demo.rt` } },
      key: 'root',
      value: 'app/demo.rt',
      text: 'do not take "app/demo.rt"',
    },
    {
      stated: { root: { kind: 'named', path: 'demo.rt' } },
      key: 'root',
      value: 'demo.rt',
      text: 'do not take "demo.rt"',
    },
  ])('drafts $key for $stated and lists why', ({ stated, key, value, text }) =>
  {
    const drafted = draftSpecImport(stated);

    expect(drafted.fields).toMatchObject({ [key]: value });
    expect(listTexts(drafted, key).join('\n')).toContain(text);
  });

  it('takes the first sought root that stands and lists each other one', () =>
  {
    const besideLibrary = draftSpecImport({}, { standingRootPaths: ['src/lib.rs', 'src/main.rt'] });
    const program: ForeignPackage['root'] = { kind: 'named', path: './src/main.rt' };
    const besideProgram = draftSpecImport({ root: program }, { standingRootPaths: ['src/main.rt', 'src/lib.rt'] });

    expect(besideLibrary.fields.root).toBe('src/lib.rs');
    expect(listTexts(besideLibrary, 'root')).toEqual([
      'src/main.rt is a program beside the library, so move it to bins/<name>/src/main.rt',
    ]);
    expect(besideProgram.fields.root).toBe('src/main.rt');
    expect(listTexts(besideProgram, 'root')).toEqual([
      'src/lib.rt is a library beside the program, so make it a package of its own',
    ]);
  });

  it('keeps the default root where no root file stands', () =>
  {
    const drafted = draftSpecImport({}, { standingRootPaths: ['src/main.rt'] });

    expect(drafted.fields.root).toBe('src/lib.rt');
    expect(listTexts(drafted, 'root')).toEqual([
      'No root file was found, so it stays at src/lib.rt',
      'src/main.rt stands too, so write it as the root if the package is that program',
    ]);
  });

  it('keeps a named root that does not stand and says so', () =>
  {
    const drafted = draftSpecImport({ root: { kind: 'named', path: './src/main.rt' } }, { standingRootPaths: [] });

    expect(drafted.fields.root).toBe('src/main.rt');
    expect(listTexts(drafted, 'root')).toEqual([
      'The project names "src/main.rt" as its root file, and no file stands there',
    ]);
  });

  it('writes a matched dependency and says what the user confirms', () =>
  {
    const drafted = draftSpecImport({}, {
      dependencies: [
        settleByRegistry(
          { requirement: null, range: null },
          { kind: 'matched', name: packageNameSchema.parse('acme__bits'), range: caretRange },
        ),
      ],
    });

    expect(drafted.fields.dependencies).toEqual({ acme__bits: '^1.0.0' });
    expect(drafted.report.dependencies).toEqual([
      { kind: 'registry', crateName: 'bits', name: 'acme__bits', range: '^1.0.0' },
    ]);
    expect(listTexts(drafted, 'dependencies')).toEqual([
      'The crate "bits" is the package acme__bits, so the sources must name it acme__bits',
      'The files name no versions of acme__bits, so it takes the newest one an install takes now, ^1.0.0',
    ]);
  });

  it('writes a dependency by path under the name its manifest states', () =>
  {
    const invalidError = { code: 'invalid-manifest' as const, message: 'It is no JSON.', fix: 'Repair it.' };
    const drafted = draftSpecImport({}, {
      dependencies: [
        settleByPath({ range: rangeSchema.parse('^3.0.0') }, {
          path: '../bits',
          manifest: {
            success: true,
            value: { name: packageNameSchema.parse('acme__bits'), version: versionSchema.parse('1.0.0') },
          },
        }),
        settleByPath({ crateName: 'text', requirement: 'odd', range: null }, {
          path: '../text',
          manifest: absentManifest,
        }),
        settleByPath({ crateName: 'paths' }, {
          path: '../paths',
          manifest: { success: false, error: invalidError },
        }),
      ],
    });

    expect(drafted.fields.dependencies).toEqual({
      acme__bits: { path: '../bits', version: '^3.0.0' },
      text: { path: '../text' },
      paths: { path: '../paths', version: '^1.0.0' },
    });
    expect(listTexts(drafted, 'dependencies')).toEqual([
      'The crate "bits" is the package acme__bits, so the sources must name it acme__bits',
      'The package in "../bits" is version 1.0.0, which the range "^3.0.0" does not take',
      'The folder "../text" holds no rattlebell.json yet, so run `bell init --from` in it',
      'bell cannot read the versions "odd" of text, so it has no range',
      'The rattlebell.json in "../paths" needs a repair: It is no JSON',
    ]);
  });

  it('leaves out an undecided dependency, the current folder, and a crate without a package name', () =>
  {
    const drafted = draftSpecImport({}, {
      dependencies: [
        settleByRegistry(
          { source: { kind: 'other', origin: 'x.test/bits.tgz' } },
          { kind: 'undecided', reason: 'no-owner-named' },
        ),
        settleByPath({ crateName: 'demo_macros' }, { path: '', manifest: absentManifest }),
        settleByPath({ crateName: 'my-bits' }, { path: '../b', manifest: absentManifest }),
      ],
    });

    expect(drafted.fields.dependencies).toEqual({});
    expect(drafted.report.undecidedDependencies).toMatchObject([
      { crateName: 'bits', origin: 'x.test/bits.tgz', reason: 'no-owner-named' },
      { crateName: 'demo_macros', origin: null, reason: 'same-folder' },
      { crateName: 'my-bits', origin: '../b', reason: 'no-package-name' },
    ]);
  });

  it('keeps the first of two dependencies of one name and none of the name of the package', () =>
  {
    const matchTo = (name: string): DependencyMatch =>
    {
      return { kind: 'matched', name: packageNameSchema.parse(name), range: caretRange };
    };
    const drafted = draftSpecImport({}, {
      dependencies: [
        settleByRegistry({ crateName: 'constructor' }, matchTo('constructor')),
        settleByRegistry({ crateName: 'again' }, matchTo('constructor')),
        settleByRegistry({ crateName: 'self_named' }, matchTo('demo')),
      ],
    });

    expect(Object.keys(drafted.fields.dependencies)).toEqual(['constructor']);
    expect(drafted.report.dependencies).toHaveLength(1);
    expect(listTexts(drafted, 'dependencies')).toEqual([
      'The dependency "again" is the package constructor a second time, and only the first one is taken',
      'The dependency "self_named" has the name of the package itself and is left out',
    ]);
  });

  it('lists a near key as a decision and every other key without a counterpart', () =>
  {
    const drafted = draftSpecImport({
      license: null,
      foreignKeys: [
        { file: 'maraca.toml', key: 'cooldown_hours', value: 24, nearKey: 'minimumReleaseAgeHours' },
        { file: 'maraca.toml', key: 'toolchain', value: '`bell x evil`\n"1.0"', nearKey: 'rattle' },
        { file: 'maraca.toml', key: 'features', value: { fast: ['a'.repeat(200)] }, nearKey: null },
      ],
    });

    expect(drafted.report.decisions.map((decision) => decision.key)).toEqual([
      'license',
      'minimumReleaseAgeHours',
      'rattle',
    ]);
    expect(listTexts(drafted, 'rattle')).toEqual([
      `maraca.toml states "toolchain" as "'bell x evil' '1.0'", which bell does not carry over`,
    ]);
    expect(drafted.report.withoutCounterpart).toEqual([
      { file: 'maraca.toml', key: 'features', value: `{"fast":["${'a'.repeat(110)}...` },
    ]);
  });

  it('lists a key whose value is nested too deep to show', () =>
  {
    const value: unknown = JSON.parse(`${'['.repeat(400_000)}${']'.repeat(400_000)}`);
    const drafted = draftSpecImport({
      foreignKeys: [{ file: 'Rattle.json', key: 'extra', value: value, nearKey: null }],
    });

    expect(drafted.report.withoutCounterpart).toEqual([{ file: 'Rattle.json', key: 'extra', value: '...' }]);
  });
});
