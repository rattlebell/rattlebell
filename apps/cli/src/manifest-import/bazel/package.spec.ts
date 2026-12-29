import { describe, expect, it } from 'vitest';

import type { ForeignPackage } from '../foreign/package.ts';

import { getSpecError, getSpecValue } from '../../testing/bell-result.ts';
import { buildForeignFile } from '../foreign/package.fixtures.ts';
import { readBazelPackage } from './package.ts';

const loadLine = 'load("@rattle//bazel:rules.bzl", "rattle_binary", "rattle_library", "rattle_test")\n';

const readBuild = (text: string): ForeignPackage =>
{
  return getSpecValue(readBazelPackage([buildForeignFile('BUILD.bazel', `${loadLine}${text}`)]));
};

describe('readBazelPackage', () =>
{
  it('reads a package of Rattlery from all of its files', () =>
  {
    const rattleryJson = {
      cache_key: 'sha256:9b1f',
      deps: [
        { manifest: 'sha256:77c0', name: 'github.com/acme/flat_lib', version: '2.1.0' },
        { manifest: 'sha256:77c1', name: 'acme/words', version: '1.0.0' },
        { manifest: 'sha256:77c2', name: 'github.com/acme/unused', version: '1.0.0' },
      ],
      description: 'Plane geometry with proofs',
      keywords: ['geometry'],
      license: 'Apache-2.0',
      name: 'github.com/acme/plane-geometry',
      toolchain: 'sha256:e07b',
      version: '1.4.0',
    };
    const module = `module(name = "geometry", version = "1.4.0")

bazel_dep(name = "rattle")
local_path_override(module_name = "rattle", path = ".rtly/rattle")
bazel_dep(name = "rtly_github.com_acme_flat__lib", version = "2.1.0")
bazel_dep(name = "rtly_github.com_acme_words", version = "1.0.0", repo_name = "words")
`;
    const build = `rattle_library(
    name = "geometry",
    deps = [
        "@rattle//library/std",
        "@rtly_github.com_acme_flat__lib//:flat",
        "@words//lists:lists",
    ],
)

rattle_test(
    name = "geometry_test",
    size = "small",
    crate = ":geometry",
)
`;

    expect(getSpecValue(readBazelPackage([
      buildForeignFile('rattlery.json', JSON.stringify(rattleryJson)),
      buildForeignFile('BUILD.bazel', `${loadLine}${build}`),
      buildForeignFile(
        'rtly.toml',
        'dependencies = ["github.com/acme/flat_lib@>2.1"]\ncooldown_hours = 24\ntoolchain = "0.1.0"\n',
      ),
      buildForeignFile('MODULE.bazel', module),
    ]))).toEqual({
      tool: 'rattlery',
      crateName: 'geometry',
      version: '1.4.0',
      description: 'Plane geometry with proofs',
      license: 'Apache-2.0',
      repository: 'https://github.com/acme/plane-geometry',
      readme: null,
      keywords: ['geometry'],
      root: { kind: 'sought', paths: ['src/lib.rt', 'src/lib.rs'] },
      dependencies: [
        {
          crateName: 'flat',
          requirement: '>2.1',
          range: '>2.1.0',
          source: { kind: 'github', owner: 'acme', origin: 'github.com/acme/flat_lib' },
        },
        {
          crateName: 'lists',
          requirement: '1.0.0',
          range: '^1.0.0',
          source: { kind: 'github', owner: 'acme', origin: 'github.com/acme/words' },
        },
      ],
      libraryCrateNames: ['std'],
      otherCrates: [],
      foreignKeys: [
        {
          file: 'BUILD.bazel',
          key: 'rattle_test',
          value: { name: 'geometry_test', size: 'small', crate: ':geometry' },
          nearKey: null,
        },
        { file: 'rattlery.json', key: 'cache_key', value: 'sha256:9b1f', nearKey: null },
        { file: 'rattlery.json', key: 'toolchain', value: 'sha256:e07b', nearKey: 'rattle' },
        { file: 'rattlery.json', key: 'deps.0.manifest', value: 'sha256:77c0', nearKey: null },
        { file: 'rattlery.json', key: 'deps.1.manifest', value: 'sha256:77c1', nearKey: null },
        { file: 'rattlery.json', key: 'deps.2.manifest', value: 'sha256:77c2', nearKey: null },
        { file: 'rtly.toml', key: 'cooldown_hours', value: 24, nearKey: 'minimumReleaseAgeHours' },
        { file: 'rtly.toml', key: 'toolchain', value: '0.1.0', nearKey: 'rattle' },
        {
          file: 'rattlery.json',
          key: 'deps.2',
          value: { name: 'github.com/acme/unused', version: '1.0.0' },
          nearKey: null,
        },
        { file: 'MODULE.bazel', key: 'bazel_dep', value: { name: 'rattle' }, nearKey: null },
        {
          file: 'MODULE.bazel',
          key: 'local_path_override',
          value: { module_name: 'rattle', path: '.rtly/rattle' },
          nearKey: null,
        },
      ],
      unreadParts: [],
      decisions: [{
        key: 'repository',
        text:
          '"https://github.com/acme/plane-geometry" comes from the address "github.com/acme/plane-geometry" of Rattlery',
      }],
    });
  });

  it('names a package of Rattlery without a BUILD file after its address', () =>
  {
    const text = JSON.stringify({
      name: 'acme/bit-math',
      deps: [{ name: 'gitlab.com/acme/tools/hex-codec', version: '1.0.0' }],
    });
    const result = getSpecValue(readBazelPackage([buildForeignFile('rattlery.json', text)]));

    expect(result).toMatchObject({
      crateName: 'bit_math',
      repository: 'https://github.com/acme/bit-math',
      dependencies: [{
        crateName: 'hex_codec',
        range: '^1.0.0',
        source: { kind: 'other', origin: 'gitlab.com/acme/tools/hex-codec' },
      }],
    });
    expect(result.decisions.map((decision) => decision.key)).toEqual(['name', 'repository']);
  });

  it.each([
    [
      'full name',
      'bazel_dep(name = "rtly_github.com_acme_bits", version = "1.0.0", repo_name = "bits")',
      'local_path_override(module_name = "rtly_github.com_acme_bits", path = "../bits")',
    ],
    [
      'older name',
      'bazel_dep(name = "rtly_acme_bits", version = "1.0.0")',
      'local_path_override(module_name = "rtly_acme_bits", path = "../bits")',
    ],
  ])('takes the module of a package of Rattlery without a BUILD file by its %s', (_, bazelDep, pathOverride) =>
  {
    const { dependencies, foreignKeys } = getSpecValue(readBazelPackage([
      buildForeignFile(
        'rattlery.json',
        '{"name":"acme/circles","deps":[{"name":"github.com/acme/bits","version":"1.0.0"}]}',
      ),
      buildForeignFile('MODULE.bazel', `${bazelDep}\n${pathOverride}\n`),
    ]));

    expect(dependencies).toMatchObject([{
      crateName: 'bits',
      source: { kind: 'path', folder: { file: 'MODULE.bazel', path: '../bits' } },
    }]);
    expect(foreignKeys).toEqual([]);
  });

  it('resolves each label of a package below its MODULE.bazel', () =>
  {
    const module = `module(name = "shapes", version = "0.4.0")
bazel_dep(name = "rattle", version = "0.1.0", repo_name = "rattle_lang")
bazel_dep(name = "larger", version = "0.2")
bazel_dep(name = "hex", version = "1.0.0", dev_dependency = True)
local_path_override(module_name = "hex", path = "../hex")
bazel_dep(name = "platforms", version = "1.1.0")
`;
    const { dependencies, foreignKeys, libraryCrateNames, tool, version } = getSpecValue(readBazelPackage([
      buildForeignFile(
        'BUILD.bazel',
        `load("@rattle_lang//bazel:rules.bzl", library = "rattle_library")
library(
    name = "circles",
    deps = [
        ":points",
        "//shapes/circles:helpers",
        "//shapes/lines",
        "@shapes//angles:degrees",
        "@larger",
        "@hex//codec",
        "@crates//:tiny",
        "@rattle_lang//library/std",
        "@rattle_lang//library/arena",
    ],
)
`,
      ),
      buildForeignFile('../../MODULE.bazel', module, 'shapes/circles'),
    ]));
    const buildPathSource = (path: string): unknown =>
    {
      return { kind: 'path', folder: { file: '../../MODULE.bazel', path: path } };
    };

    expect([tool, version, libraryCrateNames]).toEqual(['bazel', '0.4.0', ['std', 'arena']]);
    expect(dependencies).toEqual([
      { crateName: 'points', requirement: null, range: null, source: { kind: 'same-folder' } },
      { crateName: 'helpers', requirement: null, range: null, source: { kind: 'same-folder' } },
      { crateName: 'lines', requirement: null, range: null, source: buildPathSource('shapes/lines') },
      { crateName: 'degrees', requirement: null, range: null, source: buildPathSource('angles') },
      { crateName: 'larger', requirement: '0.2', range: '^0.2', source: { kind: 'unnamed' } },
      { crateName: 'codec', requirement: '1.0.0', range: '^1.0.0', source: buildPathSource('../hex/codec') },
      { crateName: 'tiny', requirement: null, range: null, source: { kind: 'other', origin: '@crates//:tiny' } },
    ]);
    expect(foreignKeys.map((foreignKey) => [foreignKey.key, foreignKey.value, foreignKey.nearKey])).toEqual([
      ['module.name', 'shapes', null],
      ['bazel_dep', { name: 'rattle', version: '0.1.0', repo_name: 'rattle_lang' }, 'rattle'],
      ['bazel_dep.dev_dependency', true, null],
      ['bazel_dep', { name: 'platforms', version: '1.1.0' }, null],
    ]);
  });

  it('takes the owner of a module from its git_override or its archive_override', () =>
  {
    const module = `module(name = "shapes")
bazel_dep(name = "bits")
git_override(module_name = "bits", remote = "https://github.com/Acme/bits.git", tag = "v1.0.0")
bazel_dep(name = "words", version = "1.2.0")
archive_override(
    module_name = "words",
    urls = ["https://github.com/acme/words/archive/v1.2.0.zip", "https://mirror.test/words.zip"],
)
`;
    const { dependencies, foreignKeys } = getSpecValue(readBazelPackage([
      buildForeignFile(
        'BUILD.bazel',
        `${loadLine}rattle_library(name = "circles", deps = ["@bits//tools/count", "@words"])`,
      ),
      buildForeignFile('MODULE.bazel', module),
    ]));

    expect(dependencies).toEqual([
      {
        crateName: 'count',
        requirement: null,
        range: null,
        source: { kind: 'github', owner: 'Acme', origin: 'https://github.com/Acme/bits.git' },
      },
      {
        crateName: 'words',
        requirement: '1.2.0',
        range: '^1.2.0',
        source: { kind: 'github', owner: 'acme', origin: 'https://github.com/acme/words/archive/v1.2.0.zip' },
      },
    ]);
    expect(foreignKeys.map((foreignKey) => [foreignKey.key, foreignKey.value])).toEqual([
      ['module.name', 'shapes'],
      ['git_override.tag', 'v1.0.0'],
    ]);
  });

  it('reads the one address of an archive_override before its mirrors', () =>
  {
    const module = `bazel_dep(name = "words", version = "1.0.0")
archive_override(
    module_name = "words",
    url = "https://github.com/acme/words/archive/v1.zip",
    urls = ["https://mirror.test/words.zip"],
)
`;
    const { dependencies, foreignKeys } = getSpecValue(readBazelPackage([
      buildForeignFile('BUILD.bazel', `${loadLine}rattle_library(name = "circles", deps = ["@words"])`),
      buildForeignFile('MODULE.bazel', module),
    ]));

    expect(dependencies.map((dependency) => dependency.source)).toEqual([
      { kind: 'github', owner: 'acme', origin: 'https://github.com/acme/words/archive/v1.zip' },
    ]);
    expect(foreignKeys.map((foreignKey) => foreignKey.key)).toEqual(['archive_override.urls']);
  });

  it.each([
    ['', { kind: 'path', folder: { file: 'MODULE.bazel', path: 'codec' } }],
    ['../hex', { kind: 'path', folder: { file: 'MODULE.bazel', path: '../hex/codec' } }],
    ['/opt/hex', { kind: 'other', origin: '/opt/hex' }],
  ])('finds a crate below the path %j of a local_path_override', (path, source) =>
  {
    const { dependencies } = getSpecValue(readBazelPackage([
      buildForeignFile('BUILD.bazel', `${loadLine}rattle_library(name = "circles", deps = ["@hex//codec"])`),
      buildForeignFile(
        'MODULE.bazel',
        `bazel_dep(name = "hex")\nlocal_path_override(module_name = "hex", path = "${path}")\n`,
      ),
    ]));

    expect(dependencies.map((dependency) => dependency.source)).toEqual([source]);
  });

  it('knows the own repository by the repo_name of its module', () =>
  {
    const { dependencies, foreignKeys } = getSpecValue(readBazelPackage([
      buildForeignFile('BUILD.bazel', `${loadLine}rattle_library(name = "shapes", deps = ["@sh//lines"])`),
      buildForeignFile('MODULE.bazel', 'module(name = "shapes", repo_name = "sh")'),
    ]));

    expect(dependencies).toEqual([{
      crateName: 'lines',
      requirement: null,
      range: null,
      source: { kind: 'path', folder: { file: 'MODULE.bazel', path: 'lines' } },
    }]);
    expect(foreignKeys).toEqual([]);
  });

  it('takes the owner of a package of Rattlery from its address, wherever its archive lies', () =>
  {
    const { dependencies, foreignKeys } = getSpecValue(readBazelPackage([
      buildForeignFile('rattlery.json', '{"deps":[{"name":"github.com/acme/bits","version":"1.0.0"}]}'),
      buildForeignFile(
        'BUILD.bazel',
        `${loadLine}rattle_library(name = "circles", deps = ["@rtly_github.com_acme_bits//:bits"])`,
      ),
      buildForeignFile(
        'MODULE.bazel',
        'archive_override(module_name = "rtly_github.com_acme_bits", urls = "https://mirror.test/bits.zip")',
      ),
    ]));

    expect(dependencies.map((dependency) => dependency.source)).toEqual([
      { kind: 'github', owner: 'acme', origin: 'github.com/acme/bits' },
    ]);
    expect(foreignKeys.map((foreignKey) => foreignKey.key)).toEqual(['archive_override']);
  });

  it('names a label from the root of a repository no MODULE.bazel tells', () =>
  {
    expect(readBuild('rattle_library(name = "a", deps = ["//b"])').dependencies).toEqual([
      { crateName: 'b', requirement: null, range: null, source: { kind: 'other', origin: '//b' } },
    ]);
  });

  it('takes the library before the programs, and the one program without a library', () =>
  {
    const both = readBuild('rattle_binary(name = "cli")\nrattle_library("core_lib", root = "src/head.rt")\n');
    const program = readBuild('rattle_binary(name = "cli", root = "//other:main.rt")\n');

    expect(both).toMatchObject({
      crateName: 'core_lib',
      root: { kind: 'named', path: 'src/head.rt' },
      otherCrates: [{ crateName: 'cli', folder: { file: 'BUILD.bazel', path: '' } }],
    });
    expect(program.root).toEqual({ kind: 'sought', paths: ['src/main.rt', 'src/main.rs'] });
    expect(program.foreignKeys).toEqual([
      { file: 'BUILD.bazel', key: 'rattle_binary.root', value: '//other:main.rt', nearKey: 'root' },
    ]);
  });

  it('lists what it cannot read, and the keys near one of rattlebell.json', () =>
  {
    const text = `licenses(["notice"])
package(
    default_applicable_licenses = ["//:license"],
    default_visibility = VISIBILITY,
)
exports_files(["README.md"])
DEPS = ["@rattle//library/std"]
rattle_library(
    name = "a",
    proved = False,
    deps = DEPS + [":b"],
)
`;
    const { decisions, dependencies, foreignKeys, unreadParts } = readBuild(text);

    expect(dependencies).toEqual([]);
    expect(foreignKeys.map((foreignKey) => [foreignKey.key, foreignKey.value, foreignKey.nearKey])).toEqual([
      ['rattle_library.proved', false, 'proof'],
      ['licenses', [['notice']], 'license'],
      ['package.default_applicable_licenses', ['//:license'], 'license'],
    ]);
    expect(unreadParts).toEqual([
      { file: 'BUILD.bazel', line: 8, key: null },
      { file: 'BUILD.bazel', line: 12, key: 'rattle_library.deps' },
      { file: 'BUILD.bazel', line: 5, key: 'package.default_visibility' },
    ]);
    expect(decisions).toEqual([{
      key: 'dependencies',
      text: 'Bazel alone evaluates the deps of "a" on line 12 of BUILD.bazel, so add each of its crates yourself',
    }]);
  });

  it('reads BUILD.bazel before BUILD, and the metadata of rattle.toml', () =>
  {
    const result = getSpecValue(readBazelPackage([
      buildForeignFile('rattlery.json', '{"name":"acme/a","license":"MIT"}'),
      buildForeignFile('BUILD', `${loadLine}rattle_library(name = "old")`),
      buildForeignFile('BUILD.bazel', `${loadLine}rattle_library(name = "new")`),
      buildForeignFile('rattle.toml', '[package]\nlicense = "Apache-2.0"\nrepository = "https://example.org/a"\n'),
    ]));

    expect(result).toMatchObject({
      crateName: 'new',
      license: 'MIT',
      repository: 'https://example.org/a',
      decisions: [],
      foreignKeys: [
        { file: 'rattlery.json', key: 'name', value: 'acme/a', nearKey: 'repository' },
        { file: 'rattle.toml', key: 'package.license', value: 'Apache-2.0', nearKey: 'license' },
      ],
    });
  });

  it.each([
    ['github.com/acme/a', 'https://example.org/a', 'repository'],
    ['github.com/acme/a', 'https://github.com/acme/a', null],
    ['geometry', 'https://example.org/a', 'name'],
    ['new', 'https://example.org/a', null],
  ])('lists the name %j of rattlery.json beside the repository %j near %j', (name, repository, nearKey) =>
  {
    const { foreignKeys } = getSpecValue(readBazelPackage([
      buildForeignFile('rattlery.json', JSON.stringify({ name: name })),
      buildForeignFile('BUILD.bazel', `${loadLine}rattle_library(name = "new")`),
      buildForeignFile('rattle.toml', `[package]\nrepository = "${repository}"\n`),
    ]));

    expect(foreignKeys).toEqual(
      nearKey === null ? [] : [{ file: 'rattlery.json', key: 'name', value: name, nearKey: nearKey }],
    );
  });

  it.each([
    ['github.com/acme/mono/geometry', 'https://github.com/acme/mono'],
    ['gitlab.com/acme/tools/geometry', 'https://gitlab.com/acme/tools/geometry'],
  ])('takes the repository of the address %j', (name, repository) =>
  {
    const file = buildForeignFile('rattlery.json', JSON.stringify({ name: name }));

    expect(getSpecValue(readBazelPackage([file]))).toMatchObject({ crateName: 'geometry', repository: repository });
  });

  it('lists what a further crate of the file states and the package lacks', () =>
  {
    const text = `rattle_binary(
    name = "cli",
    deps = ["//args", "//shared", ":core_lib"],
    proved = False,
    root = "app/main.rt",
    srcs = glob(["app/**"]),
)
rattle_library(name = "core_lib", deps = ["//shared"], proved = True)
rattle_binary(name = "tool", deps = DEPS)
`;
    const { decisions, foreignKeys, unreadParts } = readBuild(text);

    expect(foreignKeys).toEqual([
      { file: 'BUILD.bazel', key: 'rattle_library.proved', value: true, nearKey: 'proof' },
      { file: 'BUILD.bazel', key: 'rattle_binary.proved', value: false, nearKey: 'proof' },
      { file: 'BUILD.bazel', key: 'rattle_binary.root', value: 'app/main.rt', nearKey: 'root' },
    ]);
    expect(unreadParts).toEqual([
      { file: 'BUILD.bazel', line: 7, key: 'rattle_binary.srcs' },
      { file: 'BUILD.bazel', line: 10, key: 'rattle_binary.deps' },
    ]);
    expect(decisions).toEqual([
      {
        key: 'dependencies',
        text:
          'The crate "cli" in the same folder also depends on "args", so add what it needs if you keep it in this package',
      },
      {
        key: 'dependencies',
        text: 'Bazel alone evaluates the deps of "tool" on line 10 of BUILD.bazel, so add each of its crates yourself',
      },
    ]);
  });

  it.each([
    ['rattle_library(name = "a")\nrattle_library(name = "b")', 'several targets of rattle_library, which are "a", "b"'],
    ['rattle_binary(name = "a")\nrattle_binary(name = "b")', 'several targets of rattle_binary, which are "a", "b"'],
    ['rattle_library(name = NAME)', 'the rattle_library on line 2 has no name bell can read'],
    ['alias(name = "a", actual = "//a")', 'no rattle_library and no rattle_binary'],
    ['rattle_library(name = "a", deps = "b")', 'deps: Invalid input: expected array, received string'],
  ])('refuses %j', (text, problem) =>
  {
    const error = getSpecError(readBazelPackage([buildForeignFile('BUILD.bazel', `${loadLine}${text}`)]));

    expect(error.code).toBe('invalid-foreign-manifest');
    expect(error.message).toContain(problem);
  });

  it('takes no rule of another file for one of Rattle', () =>
  {
    const text = 'load("//tools:defs.bzl", "rattle_library")\nrattle_library(name = "a")\n';

    const error = getSpecError(readBazelPackage([buildForeignFile('BUILD.bazel', text)]));

    expect(error.message).toContain('no rattle_library');
  });

  it('names the folder of the crate where the file stands elsewhere', () =>
  {
    const file = buildForeignFile('../circles/BUILD.bazel', `${loadLine}rattle_library(name = "circles")`, '../lines');

    expect(getSpecError(readBazelPackage([file])).fix).toContain('`bell init --from BUILD.bazel` in "../circles"');
  });
});
