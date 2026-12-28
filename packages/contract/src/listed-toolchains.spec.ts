import { describe, expect, it } from 'vitest';

import type { ImportedToolchain } from './listed-toolchains.ts';

import { buildSpecAnthropicCompiler, buildSpecFoundationCompiler } from './compilers.fixtures.ts';
import { compilerPinSchema } from './compilers.ts';
import {
  buildSpecImportedToolchain,
  buildSpecIntegrity,
  buildSpecToolchainBuild,
  SPEC_BUILD_ARCHIVE,
  SPEC_COMPILER_INTEGRITY,
  SPEC_PROOF_KIT_ARCHIVE,
  specBuiltToolchain,
} from './listed-toolchains.fixtures.ts';
import {
  findImportedToolchain,
  findNewestInstallableToolchain,
  findPinnedToolchain,
  getCompilerArchives,
  getRebuildState,
  getToolchainIntegrities,
  isToolchainOfPin,
  listProofKitArchives,
  toolchainListSchema,
} from './listed-toolchains.ts';

const IMPORTED_AT = '2026-12-21T09:00:00.000Z';

const importedToolchain = buildSpecImportedToolchain({
  compiler: buildSpecFoundationCompiler(),
  importedAt: IMPORTED_AT,
  proofKit: SPEC_PROOF_KIT_ARCHIVE,
});

const toolchainWithoutKit = buildSpecImportedToolchain({
  compiler: buildSpecFoundationCompiler('0.1.0-preview.2'),
  importedAt: IMPORTED_AT,
  proofKit: null,
});

const macToolchain: ImportedToolchain = {
  ...toolchainWithoutKit,
  compiler: { ...buildSpecFoundationCompiler('0.1.0-preview.9'), target: 'aarch64-darwin' },
};

describe('toolchainListSchema', () =>
{
  it('keeps an imported toolchain, one without a kit, one for a Mac, one with its rebuild, and one the registry built', () =>
  {
    const rebuild = { build: buildSpecToolchainBuild('rebuild-1'), compilerIntegrity: SPEC_COMPILER_INTEGRITY };
    const list = {
      toolchains: [
        { ...importedToolchain, rebuild: rebuild },
        importedToolchain,
        toolchainWithoutKit,
        macToolchain,
        specBuiltToolchain,
      ],
    };

    expect(toolchainListSchema.parse(list)).toEqual(list);
  });

  it('drops an entry whose kind, distribution, or target it does not know, whatever else the entry holds', () =>
  {
    const compiler = importedToolchain.compiler;
    const list = {
      toolchains: [
        { kind: 'mirrored', compiler: compiler },
        { ...importedToolchain, compiler: { ...compiler, distribution: 'somebody', version: 7 } },
        { ...importedToolchain, compiler: { ...compiler, target: 'aarch64-linux' }, archives: null },
        importedToolchain,
      ],
    };

    expect(toolchainListSchema.parse(list)).toEqual({ toolchains: [importedToolchain] });
  });

  it('drops the fields it does not know', () =>
  {
    const list = { toolchains: [{ ...importedToolchain, channel: 'preview' }], generatedAt: IMPORTED_AT };

    expect(toolchainListSchema.parse(list)).toEqual({ toolchains: [importedToolchain] });
  });

  it.each([
    {
      case: 'a compiler without its version',
      toolchain: { ...importedToolchain, compiler: { ...importedToolchain.compiler, version: null } },
    },
    {
      case: 'an abbreviated commit',
      toolchain: { ...importedToolchain, compiler: { ...importedToolchain.compiler, commit: '5e4eded' } },
    },
    {
      case: 'no archive to build with',
      toolchain: { ...importedToolchain, archives: { build: null, proofKit: SPEC_PROOF_KIT_ARCHIVE } },
    },
    {
      case: 'a release read without TLS',
      toolchain: {
        ...importedToolchain,
        upstreamArchive: { ...importedToolchain.upstreamArchive, url: 'http://example.test/release.tar.zst' },
      },
    },
    {
      case: 'a compiler hash of another digest',
      toolchain: { ...importedToolchain, compilerIntegrity: 'sha512-AAAA' },
    },
    { case: 'no word on its rebuild', toolchain: { ...importedToolchain, rebuild: undefined } },
    {
      case: 'a single build of the registry',
      toolchain: { ...specBuiltToolchain, builds: [buildSpecToolchainBuild('run-1')] },
    },
    {
      case: 'an archive of no bytes',
      toolchain: { ...specBuiltToolchain, archive: { ...SPEC_BUILD_ARCHIVE, sizeBytes: 0 } },
    },
  ])('refuses a toolchain of a kind it knows with $case', (testCase) =>
  {
    expect(toolchainListSchema.safeParse({ toolchains: [testCase.toolchain] }).success).toBe(false);
  });
});

describe('getRebuildState', () =>
{
  const build = buildSpecToolchainBuild('rebuild-1');

  it.each([
    { state: 'pending', rebuild: null },
    { state: 'same-bytes', rebuild: { build: build, compilerIntegrity: SPEC_COMPILER_INTEGRITY } },
    { state: 'other-bytes', rebuild: { build: build, compilerIntegrity: buildSpecIntegrity('o') } },
  ])('is $state by the hash of the compiler alone', (testCase) =>
  {
    expect(getRebuildState({ ...importedToolchain, rebuild: testCase.rebuild })).toBe(testCase.state);
  });
});

describe('getToolchainIntegrities', () =>
{
  it('gives the hash of the compiler and of each archive, and null for a kit the registry does not hold', () =>
  {
    const integrities = { compilerIntegrity: SPEC_COMPILER_INTEGRITY, buildIntegrity: SPEC_BUILD_ARCHIVE.integrity };

    expect(getToolchainIntegrities(importedToolchain)).toEqual({
      ...integrities,
      proofKitIntegrity: SPEC_PROOF_KIT_ARCHIVE.integrity,
    });
    expect(getToolchainIntegrities(toolchainWithoutKit)).toEqual({ ...integrities, proofKitIntegrity: null });
  });
});

describe('isToolchainOfPin', () =>
{
  it.each([
    { title: 'the release the pin names', toolchain: toolchainWithoutKit, version: '0.1.0-preview.2', matches: true },
    { title: 'another release', toolchain: importedToolchain, version: '0.1.0-preview.2', matches: false },
    { title: 'the release for a Mac', toolchain: macToolchain, version: '0.1.0-preview.9', matches: false },
  ])('answers $matches for $title', (testCase) =>
  {
    const pin = compilerPinSchema.parse(`rattle-foundation@${testCase.version}`);

    expect(isToolchainOfPin(testCase.toolchain, pin)).toBe(testCase.matches);
  });
});

describe('findPinnedToolchain', () =>
{
  const pin = compilerPinSchema.parse('rattle-foundation@0.1.0-preview.2');

  it('takes the first of two commits of the version the pin names', () =>
  {
    const otherCommit = {
      ...toolchainWithoutKit,
      compiler: buildSpecFoundationCompiler('0.1.0-preview.2', 'a'.repeat(40)),
    };

    expect(findPinnedToolchain([importedToolchain, toolchainWithoutKit, otherCommit], pin)).toBe(toolchainWithoutKit);
  });

  it('finds none where the registry lists the release only as one it built itself, or not at all', () =>
  {
    const built = { ...specBuiltToolchain, compiler: toolchainWithoutKit.compiler };

    expect(findPinnedToolchain([built, importedToolchain], pin)).toBeNull();
    expect(findPinnedToolchain([], pin)).toBeNull();
  });
});

describe('findImportedToolchain', () =>
{
  it('finds the imported toolchain of the very compiler alone', () =>
  {
    expect(findImportedToolchain([toolchainWithoutKit, importedToolchain], importedToolchain.compiler))
      .toBe(importedToolchain);
    expect(findImportedToolchain([macToolchain, importedToolchain], macToolchain.compiler)).toBe(macToolchain);
    expect(findImportedToolchain([importedToolchain], toolchainWithoutKit.compiler)).toBeNull();
  });

  it('finds none where the registry built the compiler itself, or lists none at all', () =>
  {
    const built = { ...specBuiltToolchain, compiler: toolchainWithoutKit.compiler };

    expect(findImportedToolchain([built], toolchainWithoutKit.compiler)).toBeNull();
    expect(findImportedToolchain([], toolchainWithoutKit.compiler)).toBeNull();
  });
});

describe('findNewestInstallableToolchain', () =>
{
  it('goes by the version, so an older release imported later stays behind', () =>
  {
    const importedLater = { ...toolchainWithoutKit, importedAt: '2026-12-24T09:00:00.000Z' };

    expect(findNewestInstallableToolchain([importedLater, importedToolchain], 'x86_64-linux')).toBe(importedToolchain);
  });

  it('passes over a newer toolchain of another target', () =>
  {
    const toolchains = [macToolchain, importedToolchain];

    expect(findNewestInstallableToolchain(toolchains, 'x86_64-linux')).toBe(importedToolchain);
    expect(findNewestInstallableToolchain(toolchains, 'aarch64-darwin')).toBe(macToolchain);
  });

  it('passes over a toolchain the registry built and one of another distribution', () =>
  {
    const importedElsewhere = { ...importedToolchain, compiler: buildSpecAnthropicCompiler() };

    expect(
      findNewestInstallableToolchain([specBuiltToolchain, importedElsewhere, toolchainWithoutKit], 'x86_64-linux'),
    )
      .toBe(toolchainWithoutKit);
    expect(findNewestInstallableToolchain([specBuiltToolchain, importedElsewhere], 'x86_64-linux')).toBeNull();
  });
});

describe('getCompilerArchives', () =>
{
  it('names each archive by the compiler and its kind, and gives null for a kit the registry does not hold', () =>
  {
    expect(getCompilerArchives(importedToolchain)).toEqual({
      build: { compiler: importedToolchain.compiler, kind: 'build', ...SPEC_BUILD_ARCHIVE },
      proofKit: { compiler: importedToolchain.compiler, kind: 'proof-kit', ...SPEC_PROOF_KIT_ARCHIVE },
    });
    expect(getCompilerArchives(toolchainWithoutKit)).toEqual({
      build: { compiler: toolchainWithoutKit.compiler, kind: 'build', ...SPEC_BUILD_ARCHIVE },
      proofKit: null,
    });
  });
});

describe('listProofKitArchives', () =>
{
  it('names the kit of each imported toolchain that has one, in the order of the list', () =>
  {
    const newerToolchain = buildSpecImportedToolchain({
      compiler: buildSpecFoundationCompiler('0.1.0-preview.4'),
      importedAt: IMPORTED_AT,
      proofKit: { integrity: buildSpecIntegrity('q'), sizeBytes: 7 },
    });

    expect(listProofKitArchives([newerToolchain, specBuiltToolchain, toolchainWithoutKit, importedToolchain]))
      .toEqual([
        { compiler: newerToolchain.compiler, kind: 'proof-kit', integrity: buildSpecIntegrity('q'), sizeBytes: 7 },
        { compiler: importedToolchain.compiler, kind: 'proof-kit', ...SPEC_PROOF_KIT_ARCHIVE },
      ]);
  });
});
