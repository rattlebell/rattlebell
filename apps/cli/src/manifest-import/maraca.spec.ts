import { describe, expect, it } from 'vitest';

import type { ForeignPackage } from './foreign/package.ts';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { buildForeignFile } from './foreign/package.fixtures.ts';
import { readMaracaPackage } from './maraca.ts';

const readMaraca = (text: string): ForeignPackage =>
{
  return getSpecValue(readMaracaPackage([buildForeignFile('maraca.toml', text)]));
};

describe('readMaracaPackage', () =>
{
  it('maps every field it knows and lists every other key', () =>
  {
    const text = `[package]
name = "my_crypto"
version = "0.3.0"
edition = "2026"
kind = "lib"
proved = true
description = "Hashes with contracts."
license = "Apache-2.0"
repository = "https://github.com/acme/my_crypto"
readme = "docs/README.md"
keywords = ["crypto", "verified"]

[toolchain]
rattle = "0.1.0"

[policy]
level = "strict"
cooldown_hours = 72
allow_unproved = ["words"]

[dev-dependencies]
checks = "1"
`;

    expect(readMaraca(text)).toEqual({
      tool: 'maraca',
      crateName: 'my_crypto',
      version: '0.3.0',
      description: 'Hashes with contracts.',
      license: 'Apache-2.0',
      repository: 'https://github.com/acme/my_crypto',
      readme: 'docs/README.md',
      keywords: ['crypto', 'verified'],
      root: { kind: 'sought', paths: ['src/lib.rt', 'src/lib.rs', 'lib.rt', 'lib.rs'] },
      dependencies: [],
      libraryCrateNames: [],
      otherCrates: [],
      foreignKeys: [
        { file: 'maraca.toml', key: 'dev-dependencies', value: { checks: '1' }, nearKey: null },
        { file: 'maraca.toml', key: 'package.edition', value: '2026', nearKey: null },
        { file: 'maraca.toml', key: 'package.proved', value: true, nearKey: 'proof' },
        { file: 'maraca.toml', key: 'toolchain.rattle', value: '0.1.0', nearKey: 'rattle' },
        { file: 'maraca.toml', key: 'policy.level', value: 'strict', nearKey: null },
        { file: 'maraca.toml', key: 'policy.cooldown_hours', value: 72, nearKey: 'minimumReleaseAgeHours' },
        { file: 'maraca.toml', key: 'policy.allow_unproved', value: ['words'], nearKey: 'unsafeDependencies' },
      ],
      unreadParts: [],
      decisions: [],
    });
  });

  it('reads [seed] and [audit], the crate name, the root, and the kind of a program', () =>
  {
    const named = readMaraca('[seed]\nname = "acme_grid"\ncrate_name = "grid"\nroot = "src/float.rt"\n');
    const program = readMaraca('[seed]\nname = "cli"\nkind = "bin"\n[audit]\ncooldown-hours = 24\n');

    expect(named).toMatchObject({ crateName: 'grid', version: null, root: { kind: 'named', path: 'src/float.rt' } });
    expect(named.foreignKeys).toEqual([
      { file: 'maraca.toml', key: 'seed.name', value: 'acme_grid', nearKey: 'name' },
    ]);
    expect(program.root).toEqual({ kind: 'sought', paths: ['src/main.rt', 'src/main.rs', 'main.rt', 'main.rs'] });
    expect(program.foreignKeys).toEqual([
      { file: 'maraca.toml', key: 'audit.cooldown-hours', value: 24, nearKey: 'minimumReleaseAgeHours' },
    ]);
  });

  it('reads each source of a dependency', () =>
  {
    const text = `[package]
name = "app"

[dependencies]
std = "0.1"
sha256 = "0.1.0"
money = { path = "./../money/", version = "^1.2" }
disk = { path = "/srv/disk" }
bits = { git = "https://github.com/acme/bits.git", tag = "v1.0.0" }
words = { git = "git@github.com:Acme-Org/words" }
trees = { git = "https://github.com.example.org/acme/trees" }
hex = { version = "=2.0.0", registry = "https://registry.example.org" }
both = { path = "../both", git = "https://github.com/acme/both" }
odd = "latest"
`;
    const { dependencies, libraryCrateNames, foreignKeys } = readMaraca(text);
    const file = 'maraca.toml';

    expect(libraryCrateNames).toEqual(['std']);
    expect(dependencies).toEqual([
      { crateName: 'sha256', requirement: '0.1.0', range: '^0.1.0', source: { kind: 'unnamed' } },
      {
        crateName: 'money',
        requirement: '^1.2',
        range: '^1.2',
        source: { kind: 'path', folder: { file: file, path: '../money' } },
      },
      { crateName: 'disk', requirement: null, range: null, source: { kind: 'other', origin: '/srv/disk' } },
      {
        crateName: 'bits',
        requirement: null,
        range: null,
        source: { kind: 'github', owner: 'acme', origin: 'https://github.com/acme/bits.git' },
      },
      {
        crateName: 'words',
        requirement: null,
        range: null,
        source: { kind: 'github', owner: 'Acme-Org', origin: 'git@github.com:Acme-Org/words' },
      },
      {
        crateName: 'trees',
        requirement: null,
        range: null,
        source: { kind: 'other', origin: 'https://github.com.example.org/acme/trees' },
      },
      {
        crateName: 'hex',
        requirement: '=2.0.0',
        range: '=2.0.0',
        source: { kind: 'other', origin: 'https://registry.example.org' },
      },
      {
        crateName: 'both',
        requirement: null,
        range: null,
        source: { kind: 'path', folder: { file: file, path: '../both' } },
      },
      { crateName: 'odd', requirement: 'latest', range: null, source: { kind: 'unnamed' } },
    ]);
    expect(foreignKeys).toEqual([
      { file: file, key: 'dependencies.bits.tag', value: 'v1.0.0', nearKey: null },
      { file: file, key: 'dependencies.both.git', value: 'https://github.com/acme/both', nearKey: null },
    ]);
  });

  it('lists a dependency with the name of an object instead of dropping it', () =>
  {
    const { dependencies, foreignKeys } = readMaraca(
      '[package]\nname = "app"\n[dependencies]\n__proto__ = "1"\nconstructor = "2"\n',
    );

    expect(dependencies.map((dependency) => dependency.crateName)).toEqual(['constructor']);
    expect(foreignKeys.map((foreignKey) => foreignKey.key)).toEqual(['dependencies.__proto__']);
  });

  it.each([
    ['[package]\nname = "math"\nkind = "root"\n', 'rattlebell builds no proof library without Rattle code'],
    ['[workspace]\nmembers = ["crates/*"]\n', 'it names no package'],
    ['[package]\nname = "a"\n[seed]\nname = "b"\n', 'it holds both [package] and [seed]'],
    ['[package]\nname = 5\n', 'package.name: Invalid input: expected string, received number'],
    ['[package]\nname = "a"\n[dependencies]\nb = { path = 5 }\n', 'dependencies.b: Invalid input'],
    ['[package]\nname = secret\n', 'it is not valid TOML'],
  ])('refuses %j', (text, problem) =>
  {
    const error = getSpecError(readMaracaPackage([buildForeignFile('maraca.toml', text)]));

    expect(error.code).toBe('invalid-foreign-manifest');
    expect(error.message).toContain(problem);
    expect(error.message).not.toContain('secret');
  });

  it('names the folder of the crate where the file stands above', () =>
  {
    const file = buildForeignFile('../../maraca.toml', '[package]\nname = "app"\n', 'crates/util');
    const error = getSpecError(readMaracaPackage([file]));

    expect(error.message).toContain('which are "app" in "../.."');
    expect(error.fix).toContain('`bell init --from maraca.toml` in "../.."');
  });
});
