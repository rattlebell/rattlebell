import { describe, expect, it } from 'vitest';

import type { CompilerIdentity, CompilerPin } from '@rattlebell/contract/compilers';
import type { ImportedToolchain, ListedArchive, ListedToolchain } from '@rattlebell/contract/listed-toolchains';
import type { LockedCompilerToolchain, LockfileFormat2 } from '@rattlebell/contract/lockfile';

import { compilerPinSchema } from '@rattlebell/contract/compilers';
import { buildSpecFoundationCompiler } from '@rattlebell/contract/compilers.fixtures';
import {
  buildSpecImportedToolchain,
  buildSpecIntegrity,
  SPEC_BUILD_ARCHIVE,
  SPEC_COMPILER_INTEGRITY,
  SPEC_PROOF_KIT_ARCHIVE,
  specBuiltToolchain,
} from '@rattlebell/contract/listed-toolchains.fixtures';
import { packageNameSchema } from '@rattlebell/contract/names';
import { rangeSchema } from '@rattlebell/contract/versions';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import {
  addListedProofKit,
  findListedMacToolchain,
  findLockedMacToolchain,
  findLockedToolchain,
  findNewestMacToolchainPin,
  findNewestProvingToolchainPin,
  findPublishedBuildToolchain,
  formatArchiveText,
  listPinnableToolchains,
  lockListedToolchain,
  lockToolchains,
  toLockedToolchain,
} from './toolchain-lock.ts';

const olderCompiler = buildSpecFoundationCompiler('0.1.0-preview.2', 'a'.repeat(40));
const newerCompiler = buildSpecFoundationCompiler();

const buildSpecPin = (version: string): CompilerPin =>
{
  return compilerPinSchema.parse(`rattle-foundation@${version}`);
};

const buildSpecLocked = (compiler: CompilerIdentity): LockedCompilerToolchain =>
{
  return {
    compiler: compiler,
    compilerIntegrity: SPEC_COMPILER_INTEGRITY,
    buildIntegrity: SPEC_BUILD_ARCHIVE.integrity,
    proofKitIntegrity: SPEC_PROOF_KIT_ARCHIVE.integrity,
  };
};

const buildSpecListed = (
  compiler: CompilerIdentity,
  proofKit: ListedArchive | null = SPEC_PROOF_KIT_ARCHIVE,
): ImportedToolchain =>
{
  return buildSpecImportedToolchain({
    compiler: compiler,
    importedAt: '2026-12-21T10:00:00.000Z',
    proofKit: proofKit,
  });
};

const buildSpecBuilt = (compiler: CompilerIdentity): ListedToolchain =>
{
  return { ...specBuiltToolchain, compiler: compiler };
};

const toMac = (compiler: CompilerIdentity): CompilerIdentity =>
{
  return { ...compiler, target: 'aarch64-darwin' };
};

describe('findLockedToolchain', () =>
{
  const locked = buildSpecLocked(olderCompiler);

  it.each([
    { title: 'the locked entry the pin picks', locked: locked, version: '0.1.0-preview.2', expected: locked },
    { title: 'none for a pin of another release', locked: locked, version: '0.1.0-preview.3', expected: null },
    { title: 'none without a locked entry', locked: null, version: '0.1.0-preview.2', expected: null },
  ])('answers $title', (testCase) =>
  {
    expect(findLockedToolchain(testCase.locked, buildSpecPin(testCase.version))).toBe(testCase.expected);
  });
});

describe('lockListedToolchain', () =>
{
  it('locks the commit and every hash of the release the pin names', () =>
  {
    const toolchains = [buildSpecListed(newerCompiler), buildSpecListed(olderCompiler)];

    expect(getSpecValue(lockListedToolchain(toolchains, buildSpecPin('0.1.0-preview.2')))).toEqual(
      buildSpecLocked(olderCompiler),
    );
  });

  it('locks a release without a kit with null in place of its hash', () =>
  {
    const toolchains = [buildSpecListed(newerCompiler, null)];

    expect(getSpecValue(lockListedToolchain(toolchains, buildSpecPin('0.1.0-preview.3')))).toEqual({
      ...buildSpecLocked(newerCompiler),
      proofKitIntegrity: null,
    });
  });

  it.each([
    { title: 'is not listed', toolchains: [buildSpecListed(olderCompiler), buildSpecListed(newerCompiler)] },
    {
      title: 'the registry built itself',
      toolchains: [
        buildSpecBuilt(buildSpecFoundationCompiler('0.1.0-preview.9')),
        buildSpecListed(olderCompiler),
        buildSpecListed(newerCompiler),
      ],
    },
  ])('names the newest installable release for a pin that $title', (testCase) =>
  {
    expect(getSpecError(lockListedToolchain(testCase.toolchains, buildSpecPin('0.1.0-preview.9')))).toEqual({
      code: 'toolchain-not-found',
      message:
        'The registry lists no toolchain rattle-foundation@0.1.0-preview.9 that bell can install for x86_64-linux.',
      fix:
        'Install the newest toolchain with `bell toolchain install rattle-foundation@0.1.0-preview.3`, or pick another from `bell toolchain ls`.',
    });
  });

  it('names no release when the registry lists none bell can install', () =>
  {
    const toolchains = [buildSpecBuilt(newerCompiler)];

    expect(getSpecError(lockListedToolchain(toolchains, buildSpecPin('0.1.0-preview.3')))).toEqual({
      code: 'toolchain-not-found',
      message:
        'The registry lists no toolchain rattle-foundation@0.1.0-preview.3 that bell can install for x86_64-linux.',
      fix: 'Run the command again once `bell toolchain ls` lists a toolchain.',
    });
  });
});

describe('lockToolchains', () =>
{
  const graph = { overrides: { [packageNameSchema.parse('json')]: rangeSchema.parse('^2.0.0') }, packages: {} };
  const toolchain = buildSpecLocked(newerCompiler);
  const macToolchain = buildSpecLocked({ ...newerCompiler, target: 'aarch64-darwin' });
  const macLockfile: LockfileFormat2 = {
    formatVersion: 3,
    toolchain: toolchain,
    macToolchain: macToolchain,
    ...graph,
  };

  it('writes the format 3 for a toolchain of a Mac alone, so an older bell says to update it', () =>
  {
    const lockfile: LockfileFormat2 = { formatVersion: 2, ...graph };

    expect(lockToolchains(lockfile, { toolchain: toolchain, macToolchain: macToolchain })).toEqual(macLockfile);
    expect(lockToolchains(macLockfile, { toolchain: toolchain, macToolchain: null })).toEqual({
      formatVersion: 2,
      toolchain: toolchain,
      ...graph,
    });
  });

  it('takes both away with the pin, and leaves out overrides a project does not hold', () =>
  {
    expect(lockToolchains(macLockfile, { toolchain: null, macToolchain: null })).toEqual({
      formatVersion: 2,
      ...graph,
    });
    expect(lockToolchains({ formatVersion: 2, packages: {} }, { toolchain: null, macToolchain: null })).toStrictEqual({
      formatVersion: 2,
      packages: {},
    });
  });
});

describe('listPinnableToolchains', () =>
{
  const otherCommit = buildSpecListed(buildSpecFoundationCompiler('0.1.0-preview.3', 'b'.repeat(40)));
  const toolchains = [
    buildSpecBuilt(buildSpecFoundationCompiler('0.1.0-preview.9')),
    otherCommit,
    buildSpecListed(newerCompiler),
    buildSpecListed(olderCompiler),
  ];

  it.each([
    { title: 'the first commit of a version', locked: null, first: otherCommit.compiler },
    { title: 'the commit the project locks', locked: buildSpecLocked(newerCompiler), first: newerCompiler },
    {
      title: 'the first commit where the project locks another version',
      locked: buildSpecLocked(olderCompiler),
      first: otherCommit.compiler,
    },
  ])('lists each pin once, in the order of the list, by $title', (testCase) =>
  {
    const listed = listPinnableToolchains(toolchains, testCase.locked);

    expect(listed.map((entry) => [entry.pin, entry.toolchain.compiler])).toEqual([
      ['rattle-foundation@0.1.0-preview.3', testCase.first],
      ['rattle-foundation@0.1.0-preview.2', olderCompiler],
    ]);
  });
});

describe('findNewestProvingToolchainPin', () =>
{
  it('passes over a version whose first commit has no proof kit, since the pin locks that commit', () =>
  {
    const toolchains = [
      buildSpecListed(buildSpecFoundationCompiler('0.1.0-preview.3', 'b'.repeat(40)), null),
      buildSpecListed(newerCompiler),
      buildSpecListed(olderCompiler),
    ];

    expect(findNewestProvingToolchainPin(toolchains)).toBe(buildSpecPin('0.1.0-preview.2'));
  });
});

describe('the toolchain of a Mac', () =>
{
  const olderMac = buildSpecListed(toMac(olderCompiler), null);
  const newerMac = buildSpecListed(toMac(newerCompiler), null);
  const olderPin = buildSpecPin('0.1.0-preview.2');

  it('is locked for the very compiler of the pin alone', () =>
  {
    const macToolchain = buildSpecLocked(toMac(newerCompiler));
    const otherCommit = buildSpecFoundationCompiler('0.1.0-preview.3', 'b'.repeat(40));

    expect(findLockedMacToolchain({ macToolchain: macToolchain }, newerCompiler)).toBe(macToolchain);
    expect(findLockedMacToolchain({ macToolchain: macToolchain }, otherCommit)).toBeNull();
    expect(findLockedMacToolchain({ macToolchain: buildSpecLocked(newerCompiler) }, newerCompiler)).toBeNull();
    expect(findLockedMacToolchain({}, newerCompiler)).toBeNull();
    expect(findLockedMacToolchain(null, newerCompiler)).toBeNull();
  });

  it('is listed for the very compiler of the pin alone', () =>
  {
    const toolchains = [buildSpecListed(newerCompiler), olderMac, buildSpecListed(olderCompiler)];

    expect(findListedMacToolchain(toolchains, olderCompiler)).toBe(olderMac);
    expect(findListedMacToolchain(toolchains, newerCompiler)).toBeNull();
  });

  it('stands for no pin by itself, but beside the toolchain of its compiler', () =>
  {
    const toolchains = [newerMac, buildSpecListed(olderCompiler), olderMac];

    expect(listPinnableToolchains(toolchains, null)).toEqual([
      { pin: olderPin, toolchain: buildSpecListed(olderCompiler), macToolchain: olderMac },
    ]);
    expect(getSpecError(lockListedToolchain(toolchains, buildSpecPin('0.1.0-preview.3'))).code)
      .toBe('toolchain-not-found');
  });

  it.each([
    {
      title: 'the newest release listed for both targets',
      toolchains: [buildSpecListed(newerCompiler), buildSpecListed(olderCompiler), olderMac],
      newestPin: olderPin,
    },
    {
      title: 'no release listed for a Mac alone, which no project could lock',
      toolchains: [newerMac, buildSpecListed(olderCompiler)],
      newestPin: null,
    },
  ])('gives a project without a pin $title', (testCase) =>
  {
    expect(findNewestMacToolchainPin(testCase.toolchains)).toBe(testCase.newestPin);
  });

  it('is named with its target, unlike the one of every proof', () =>
  {
    expect(formatArchiveText('build', toMac(newerCompiler)))
      .toBe('the toolchain of Rattle Foundation 0.1.0-preview.3 for macOS on Apple silicon');
    expect(formatArchiveText('build', newerCompiler)).toBe('the toolchain of Rattle Foundation 0.1.0-preview.3');
  });
});

describe('findPublishedBuildToolchain', () =>
{
  const olderMac = buildSpecListed(toMac(olderCompiler), null);
  const newerMac = buildSpecListed(toMac(newerCompiler), null);
  const older = buildSpecListed(olderCompiler);
  const newer = buildSpecListed(newerCompiler);

  it.each([
    {
      title: 'the one of the very release that proved the version, also beside a newer one',
      toolchains: [newerMac, newer, olderMac, older],
      provedWith: olderCompiler,
      chosenForMac: olderMac,
      chosenForLinux: older,
    },
    {
      title: 'the newest one of the target where that release has none for it',
      toolchains: [
        buildSpecListed(toMac(buildSpecFoundationCompiler('0.1.0-preview.1')), null),
        newerMac,
        buildSpecListed(buildSpecFoundationCompiler('0.1.0-preview.1')),
        newer,
      ],
      provedWith: olderCompiler,
      chosenForMac: newerMac,
      chosenForLinux: newer,
    },
    {
      title: 'the newest one of the target where nothing proved the version',
      toolchains: [olderMac, older, newerMac, newer],
      provedWith: null,
      chosenForMac: newerMac,
      chosenForLinux: newer,
    },
  ])('takes $title', ({ toolchains, provedWith, chosenForMac, chosenForLinux }) =>
  {
    expect(
      findPublishedBuildToolchain({ toolchains: toolchains, provedWith: provedWith, target: 'aarch64-darwin' }),
    ).toEqual(toLockedToolchain(chosenForMac));
    expect(
      findPublishedBuildToolchain({ toolchains: toolchains, provedWith: provedWith, target: 'x86_64-linux' }),
    ).toEqual(toLockedToolchain(chosenForLinux));
  });

  it('answers null while the registry lists none for the target that bell can install', () =>
  {
    const toolchains = [older, buildSpecBuilt(toMac(olderCompiler))];

    expect(
      findPublishedBuildToolchain({ toolchains: toolchains, provedWith: olderCompiler, target: 'aarch64-darwin' }),
    ).toBeNull();
  });
});

describe('addListedProofKit', () =>
{
  const locked: LockedCompilerToolchain = { ...buildSpecLocked(newerCompiler), proofKitIntegrity: null };

  it.each([
    {
      title: 'takes the kit listed for the locked build',
      toolchains: [buildSpecListed(newerCompiler)],
      expected: buildSpecLocked(newerCompiler),
    },
    {
      title: 'keeps the entry while no kit is listed',
      toolchains: [buildSpecListed(newerCompiler, null)],
      expected: locked,
    },
    {
      title: 'keeps the entry when the list holds another compiler alone',
      toolchains: [buildSpecListed(olderCompiler)],
      expected: locked,
    },
  ])('$title', (testCase) =>
  {
    expect(getSpecValue(addListedProofKit(locked, testCase.toolchains))).toEqual(testCase.expected);
  });

  it.each([
    { title: 'build', changed: { ...locked, buildIntegrity: buildSpecIntegrity('x') } },
    { title: 'compiler', changed: { ...locked, compilerIntegrity: buildSpecIntegrity('x') } },
  ])('answers integrity-mismatch for a locked $title the registry lists with another integrity', (testCase) =>
  {
    const error = getSpecError(addListedProofKit(testCase.changed, [buildSpecListed(newerCompiler)]));

    expect(error.code).toBe('integrity-mismatch');
    expect(error.message).toContain(buildSpecIntegrity('x'));
  });
});
