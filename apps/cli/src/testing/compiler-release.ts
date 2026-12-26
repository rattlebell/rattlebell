import type { ImportedToolchain } from '@rattlebell/contract/listed-toolchains';

import type { LockedRelease } from '../lib/compiler-store.ts';

import {
  buildZstdArchive,
  compilerBuildFixtureEntries,
  compilerProofKitFixtureEntries,
} from '@rattlebell/archive/archive.fixtures';
import { computeIntegrity } from '@rattlebell/archive/integrity';
import { compilerPinSchema } from '@rattlebell/contract/compilers';
import { buildSpecFoundationCompiler, SPEC_FOUNDATION_VERSION } from '@rattlebell/contract/compilers.fixtures';
import { buildSpecImportedToolchain, SPEC_COMPILER_INTEGRITY } from '@rattlebell/contract/listed-toolchains.fixtures';

export const specBuildBytes = buildZstdArchive(compilerBuildFixtureEntries);
export const specProofKitBytes = buildZstdArchive(compilerProofKitFixtureEntries);

export const SPEC_PIN = compilerPinSchema.parse(`rattle-foundation@${SPEC_FOUNDATION_VERSION}`);

// The release of the two archives as a lockfile locks it for SPEC_PIN.
export const specLockedRelease: LockedRelease = {
  compiler: buildSpecFoundationCompiler(),
  compilerIntegrity: SPEC_COMPILER_INTEGRITY,
  buildIntegrity: computeIntegrity(specBuildBytes),
  proofKitIntegrity: computeIntegrity(specProofKitBytes),
};

const listedArchives = {
  build: { integrity: specLockedRelease.buildIntegrity, sizeBytes: specBuildBytes.length },
  proofKit: { integrity: specLockedRelease.proofKitIntegrity, sizeBytes: specProofKitBytes.length },
};

// The same release as the registry lists it.
export const specListedRelease: ImportedToolchain = {
  ...buildSpecImportedToolchain({
    compiler: specLockedRelease.compiler,
    importedAt: '2026-12-21T10:00:00.000Z',
    proofKit: listedArchives.proofKit,
  }),
  archives: listedArchives,
};
