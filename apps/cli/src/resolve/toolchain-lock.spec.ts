import { describe, expect, it } from 'vitest';

import type { CompilerIdentity } from '@rattlebell/contract/compilers';
import type { ListedArchive, ListedToolchain } from '@rattlebell/contract/listed-toolchains';
import type { LockedCompilerToolchain } from '@rattlebell/contract/lockfile';

import { compilerPinSchema } from '@rattlebell/contract/compilers';
import { buildSpecFoundationCompiler } from '@rattlebell/contract/compilers.fixtures';
import {
  buildSpecImportedToolchain,
  buildSpecToolchainBuild,
  SPEC_BUILD_ARCHIVE,
  SPEC_COMPILER_INTEGRITY,
  SPEC_PROOF_KIT_ARCHIVE,
} from '@rattlebell/contract/listed-toolchains.fixtures';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { findLockedToolchain, lockListedToolchain } from './toolchain-lock.ts';

const olderCompiler = buildSpecFoundationCompiler('0.1.0-preview.2', 'a'.repeat(40));
const newerCompiler = buildSpecFoundationCompiler();

const buildSpecWanted = (version: string): Parameters<typeof findLockedToolchain>[1] =>
{
  return { pin: compilerPinSchema.parse(`rattle-foundation@${version}`), target: 'x86_64-linux' };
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
): ListedToolchain =>
{
  return buildSpecImportedToolchain({
    compiler: compiler,
    importedAt: '2026-12-21T10:00:00.000Z',
    proofKit: proofKit,
  });
};

const buildSpecBuilt = (compiler: CompilerIdentity): ListedToolchain =>
{
  return {
    kind: 'built',
    compiler: compiler,
    archive: SPEC_BUILD_ARCHIVE,
    builds: [buildSpecToolchainBuild('first'), buildSpecToolchainBuild('second')],
    verifiedAt: '2026-12-21T10:00:00.000Z',
  };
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
    expect(findLockedToolchain(testCase.locked, buildSpecWanted(testCase.version))).toBe(testCase.expected);
  });
});

describe('lockListedToolchain', () =>
{
  it('locks the commit and every hash of the release the pin names', () =>
  {
    const toolchains = [buildSpecListed(newerCompiler), buildSpecListed(olderCompiler)];

    expect(getSpecValue(lockListedToolchain(toolchains, buildSpecWanted('0.1.0-preview.2')))).toEqual(
      buildSpecLocked(olderCompiler),
    );
  });

  it('locks a release without a kit with null in place of its hash', () =>
  {
    const toolchains = [buildSpecListed(newerCompiler, null)];

    expect(getSpecValue(lockListedToolchain(toolchains, buildSpecWanted('0.1.0-preview.3')))).toEqual({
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
    expect(getSpecError(lockListedToolchain(testCase.toolchains, buildSpecWanted('0.1.0-preview.9')))).toEqual({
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

    expect(getSpecError(lockListedToolchain(toolchains, buildSpecWanted('0.1.0-preview.3')))).toEqual({
      code: 'toolchain-not-found',
      message:
        'The registry lists no toolchain rattle-foundation@0.1.0-preview.3 that bell can install for x86_64-linux.',
      fix: 'Run the command again once `bell toolchain ls` lists a toolchain.',
    });
  });
});
