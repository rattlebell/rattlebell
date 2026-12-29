import { describe, expect, it } from 'vitest';

import type { ForeignPackage } from './foreign/package.ts';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { readCargoRattlePackage } from './cargo-rattle.ts';
import { buildForeignFile } from './foreign/package.fixtures.ts';

const readRattleJson = (manifest: unknown, currentFolderPath = ''): ForeignPackage =>
{
  const file = buildForeignFile('Rattle.json', JSON.stringify(manifest), currentFolderPath);

  return getSpecValue(readCargoRattlePackage([file]));
};

const appManifest = {
  name: 'app',
  version: '0.1.0',
  crates: {
    app: { path: '.', deps: ['std', 'app_greet'] },
    app_greet: { path: 'crates/app_greet', deps: ['std'], unproved: ['io'] },
  },
};

describe('readCargoRattlePackage', () =>
{
  it('takes the crate of the current folder and the metadata of rattle.toml', () =>
  {
    const rattleToml = `[package]
name = "json"
version = "0.1.0"
license = "Apache-2.0"
description = "JSON values, no I/O"
repository = "https://github.com/acme/json"
proved = true

[proof]
checked = "2026-12-01"
`;
    const rattleJson = {
      name: 'json',
      version: '0.1.0',
      rattle: '0.1.0',
      crates: { json: { path: '.', deps: ['std'], const_eval: true, unproved: ['io'], axioms: ['Prim.Axiom.lem'] } },
      features: { default: [] },
    };

    expect(getSpecValue(readCargoRattlePackage([
      buildForeignFile('Rattle.json', JSON.stringify(rattleJson)),
      buildForeignFile('rattle.toml', rattleToml),
    ]))).toEqual({
      tool: 'cargo-rattle',
      crateName: 'json',
      version: '0.1.0',
      description: 'JSON values, no I/O',
      license: 'Apache-2.0',
      repository: 'https://github.com/acme/json',
      readme: null,
      keywords: [],
      root: { kind: 'sought', paths: ['src/lib.rt', 'src/lib.rs', 'src/main.rt', 'src/main.rs'] },
      dependencies: [],
      libraryCrateNames: ['std'],
      otherCrates: [],
      foreignKeys: [
        { file: 'Rattle.json', key: 'rattle', value: '0.1.0', nearKey: 'rattle' },
        { file: 'Rattle.json', key: 'features', value: { default: [] }, nearKey: null },
        { file: 'Rattle.json', key: 'crates.json.const_eval', value: true, nearKey: null },
        { file: 'Rattle.json', key: 'crates.json.unproved', value: ['io'], nearKey: 'proof' },
        { file: 'Rattle.json', key: 'crates.json.axioms', value: ['Prim.Axiom.lem'], nearKey: 'proof' },
        { file: 'rattle.toml', key: 'proof', value: { checked: '2026-12-01' }, nearKey: 'proof' },
        { file: 'rattle.toml', key: 'package.proved', value: true, nearKey: 'proof' },
      ],
      unreadParts: [],
      decisions: [],
    });
  });

  it('takes another crate of the file as a path and leaves its settings to its own import', () =>
  {
    const { dependencies, otherCrates, foreignKeys } = readRattleJson(appManifest);
    const folder = { file: 'Rattle.json', path: 'crates/app_greet' };

    expect(dependencies).toEqual([
      { crateName: 'app_greet', requirement: null, range: null, source: { kind: 'path', folder: folder } },
    ]);
    expect(otherCrates).toEqual([{ crateName: 'app_greet', folder: folder }]);
    expect(foreignKeys).toEqual([]);
  });

  it('takes the crate of a folder below the file, whose package has another name', () =>
  {
    const { crateName, foreignKeys } = readRattleJson(appManifest, 'crates/app_greet');

    expect(crateName).toBe('app_greet');
    expect(foreignKeys.map((foreignKey) => [foreignKey.key, foreignKey.nearKey])).toEqual([
      ['name', 'name'],
      ['crates.app_greet.unproved', 'proof'],
    ]);
  });

  it('finds the package of each crate and lists what no crate uses', () =>
  {
    const { dependencies, foreignKeys } = readRattleJson({
      name: 'server',
      version: '0.2.0',
      crates: {
        server: { path: '.', deps: ['http', 'http_client_tls', 'flat_json', 'tiny', 'lost', 'server_main'] },
        server_main: { path: '.' },
      },
      packages: {
        'http': { version: '0.1.0', path: '../http' },
        'http-client': { version: '1.2.0', url: 'https://github.com/acme/http-client/releases/a.zip', sha256: '53d6' },
        'tiny': { version: '0.0.3', url: 'https://example.org/tiny.zip' },
        'runtime': { version: '0.1.0', path: '../runtime' },
      },
      requires: { flat_json: { version: '2.0.0', from: 'github.com/acme/flat-json' }, http: '0.1.0', unused: '1.0.0' },
    });

    expect(dependencies).toEqual([
      {
        crateName: 'http',
        requirement: '0.1.0',
        range: '^0.1.0',
        source: { kind: 'path', folder: { file: 'Rattle.json', path: '../http' } },
      },
      {
        crateName: 'http_client_tls',
        requirement: '1.2.0',
        range: '^1.2.0',
        source: { kind: 'github', owner: 'acme', origin: 'https://github.com/acme/http-client/releases/a.zip' },
      },
      {
        crateName: 'flat_json',
        requirement: '2.0.0',
        range: '^2.0.0',
        source: { kind: 'github', owner: 'acme', origin: 'github.com/acme/flat-json' },
      },
      {
        crateName: 'tiny',
        requirement: '0.0.3',
        range: '~0.0.3',
        source: { kind: 'other', origin: 'https://example.org/tiny.zip' },
      },
      { crateName: 'lost', requirement: null, range: null, source: { kind: 'unnamed' } },
      { crateName: 'server_main', requirement: null, range: null, source: { kind: 'same-folder' } },
    ]);
    expect(foreignKeys.map((foreignKey) => [foreignKey.key, foreignKey.value])).toEqual([
      ['packages.runtime', { version: '0.1.0', path: '../runtime' }],
      ['packages.http-client.sha256', '53d6'],
      ['requires.unused', '1.0.0'],
    ]);
  });

  it('takes the folder of a package as the path of the crate of its name alone', () =>
  {
    const readDependencies = (deps: string[]): ForeignPackage['dependencies'] =>
    {
      return readRattleJson({
        crates: { app: { deps: deps } },
        packages: { http: { version: '0.1.0', path: '../http' } },
      }).dependencies;
    };
    const furtherCrate = {
      crateName: 'http_tls',
      requirement: '0.1.0',
      range: '^0.1.0',
      source: { kind: 'package-folder', origin: '../http' },
    };

    expect(readDependencies(['http_tls'])).toEqual([furtherCrate]);
    expect(readDependencies(['http', 'http_tls'])).toEqual([
      {
        crateName: 'http',
        requirement: '0.1.0',
        range: '^0.1.0',
        source: { kind: 'path', folder: { file: 'Rattle.json', path: '../http' } },
      },
      furtherCrate,
    ]);
  });

  it.each([
    [
      'a path and a url',
      { packages: { lib: { version: '1.0.0', path: '../lib', url: 'https://github.com/acme/lib/a.zip' } } },
      { kind: 'path', folder: { file: 'Rattle.json', path: '../lib' } },
      'packages.lib.url',
    ],
    [
      'a from and a url',
      {
        packages: { lib: { version: '1.0.0', url: 'https://github.com/acme/lib/a.zip' } },
        requires: { lib: { version: '1.0.0', from: 'github.com/acme/lib' } },
      },
      { kind: 'github', owner: 'acme', origin: 'github.com/acme/lib' },
      'packages.lib.url',
    ],
    [
      'a path and a from',
      {
        packages: { lib: { version: '1.0.0', path: '../lib' } },
        requires: { lib: { version: '1.0.0', from: 'github.com/acme/lib' } },
      },
      { kind: 'path', folder: { file: 'Rattle.json', path: '../lib' } },
      'requires.lib.from',
    ],
  ])('takes the place of a package that names %s', (_, manifest, source, overruledKey) =>
  {
    const { dependencies, foreignKeys } = readRattleJson({ crates: { app: { deps: ['lib'] } }, ...manifest });

    expect(dependencies).toEqual([{ crateName: 'lib', requirement: '1.0.0', range: '^1.0.0', source: source }]);
    expect(foreignKeys.map((foreignKey) => foreignKey.key)).toEqual([overruledKey]);
  });

  it('lists the settings and the lacked dependencies of a further crate in the current folder alone', () =>
  {
    const { foreignKeys, decisions } = readRattleJson({
      name: 'a',
      crates: {
        'a': { deps: ['std', 'bits'], unproved: ['io'] },
        'cli': { deps: ['std', 'a', 'bits', 'args'], unproved: ['env'], const_eval: true },
        'a.b': { path: 'b', deps: ['text'], unproved: ['net'] },
      },
      packages: {
        bits: { version: '1.0.0', url: 'https://github.com/acme/bits' },
        args: { version: '2.0.0', url: 'https://github.com/acme/args' },
      },
    });

    expect(foreignKeys.map((foreignKey) => [foreignKey.key, foreignKey.nearKey])).toEqual([
      ['crates.a.unproved', 'proof'],
      ['crates.cli.unproved', 'proof'],
      ['crates.cli.const_eval', null],
      ['packages.args', null],
    ]);
    expect(decisions).toEqual([{
      key: 'dependencies',
      text:
        'The crate "cli" in the same folder also depends on "args", so add what it needs if you keep it in this package',
    }]);
  });

  it('takes the metadata of Rattle.json before the one of rattle.toml', () =>
  {
    const metadata = { description: 'An app.', license: 'MIT', repository: 'https://github.com/acme/app' };
    const { foreignKeys, ...foreignPackage } = getSpecValue(readCargoRattlePackage([
      buildForeignFile('Rattle.json', JSON.stringify({ ...metadata, crates: { app: {} } })),
      buildForeignFile('rattle.toml', '[package]\ndescription = "An app."\nlicense = "Apache-2.0"\n'),
    ]));

    expect(foreignPackage).toMatchObject(metadata);
    expect(foreignKeys).toEqual([
      { file: 'rattle.toml', key: 'package.license', value: 'Apache-2.0', nearKey: 'license' },
    ]);
  });

  it('leaves a second version to the user', () =>
  {
    const { version, foreignKeys } = getSpecValue(readCargoRattlePackage([
      buildForeignFile('Rattle.json', '{"name":"a","version":"0.2.0","crates":{"a":{}}}'),
      buildForeignFile('rattle.toml', '[package]\nversion = "0.1.0"\n'),
    ]));

    expect(version).toBe('0.2.0');
    expect(foreignKeys).toEqual([
      { file: 'rattle.toml', key: 'package.version', value: '0.1.0', nearKey: 'version' },
    ]);
  });

  it('names the crates with their folders and the call to run in the first one', () =>
  {
    const file = buildForeignFile('../Rattle.json', JSON.stringify(appManifest), 'docs');
    const error = getSpecError(readCargoRattlePackage([file]));

    expect(error.message).toContain('which are "app" in "..", "app_greet" in "../crates/app_greet"');
    expect(error.fix).toContain('such as `bell init --from Rattle.json` in "..".');
  });

  it('names five of many crates, and the way up from a folder below the file', () =>
  {
    const names = Array.from({ length: 100 }, (_, index) => `c${index}`);
    const crates = Object.fromEntries(names.map((name) => [name, { path: `crates/${name}` }]));
    const file = buildForeignFile('Rattle.json', JSON.stringify({ crates: crates }));
    const error = getSpecError(readCargoRattlePackage([file]));

    expect(error.message).toContain('"c4" in "crates/c4", and 95 more');
    expect(error.message).not.toContain('"c5"');
    expect(error.fix).toContain('such as `bell init --from ../../Rattle.json` in "crates/c0".');
  });

  it('seeks no package for a crate name far longer than rattlebell takes', () =>
  {
    const longName = 'a_'.repeat(400_000);
    const { dependencies } = readRattleJson({
      crates: { app: { deps: [longName] } },
      packages: { a: { version: '1.0.0', url: 'https://github.com/acme/a' } },
    });

    expect(dependencies).toEqual([
      { crateName: longName, requirement: null, range: null, source: { kind: 'unnamed' } },
    ]);
  });

  it.each([
    [{ workspace: { members: ['libs/*'] } }, 'the root of a workspace', 'in the folder of each member'],
    [{ packages: { http: { version: '1.0.0', path: '../http' } } }, 'the packages of a program', 'BUILD.bazel'],
    [{ name: 'app' }, 'it holds no crate', 'Add its crates to Rattle.json'],
    [{ crates: { a: {}, b: {} } }, 'several of its crates, which are "a", "b"', 'a folder of its own'],
    [{ crates: { a: { deps: 'std' } } }, 'crates.a.deps: Invalid input', 'Correct the value'],
    [{ crates: { a: { path: '../a' } } }, 'crates.a.path: not a folder inside the package', 'Correct the value'],
  ])('refuses %j', (manifest, problem, fix) =>
  {
    const error = getSpecError(readCargoRattlePackage([buildForeignFile('Rattle.json', JSON.stringify(manifest))]));

    expect(error.code).toBe('invalid-foreign-manifest');
    expect(error.message).toContain(problem);
    expect(error.fix).toContain(fix);
  });

  it('writes the name of a crate into a message as one line', () =>
  {
    const manifest = { crates: { 'a\n\u001B[31m\u202E"b': { path: 'x' } } };
    const error = getSpecError(readCargoRattlePackage([buildForeignFile('Rattle.json', JSON.stringify(manifest))]));

    expect(error.message).toContain(`"a [31m'b" in "x"`);
  });

  it('reads a deep value no schema names', () =>
  {
    const deepText = `${'['.repeat(100_000)}${']'.repeat(100_000)}`;
    const file = buildForeignFile('Rattle.json', `{"crates":{"a":{"deep":${deepText}}},"deep":${deepText}}`);
    const { foreignKeys } = getSpecValue(readCargoRattlePackage([file]));

    expect(foreignKeys.map((foreignKey) => foreignKey.key)).toEqual(['deep', 'crates.a.deep']);
  });
});
