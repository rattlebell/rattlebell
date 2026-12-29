import type { ImportedToolchain } from '@rattlebell/contract/listed-toolchains';

import type { LockedBuild, LockedRelease } from '../lib/compiler-store.ts';

import {
  buildZstdArchive,
  compilerBuildFixtureEntries,
  compilerProofKitFixtureEntries,
} from '@rattlebell/archive/archive.fixtures';
import { computeIntegrity } from '@rattlebell/archive/integrity';
import { buildSpecFoundationCompiler } from '@rattlebell/contract/compilers.fixtures';
import {
  buildSpecImportedToolchain,
  buildSpecIntegrity,
  SPEC_COMPILER_INTEGRITY,
} from '@rattlebell/contract/listed-toolchains.fixtures';

export const specBuildBytes = buildZstdArchive(compilerBuildFixtureEntries);
export const specProofKitBytes = buildZstdArchive(compilerProofKitFixtureEntries);
export const specMacBuildBytes = buildZstdArchive([
  ...compilerBuildFixtureEntries,
  { path: 'README-macos.txt', type: 'File', mode: 0o644, body: 'builds programs alone\n' },
]);

// What a text of bell calls the compiler of SPEC_PIN of @rattlebell/contract/compilers.fixtures, written out so a spec
// does not share the code that builds it.
export const SPEC_COMPILER_TEXT = 'Rattle Foundation 0.1.0-preview.3';

// The release of the two archives as a lockfile locks it for the same SPEC_PIN.
export const specLockedRelease: LockedRelease = {
  compiler: buildSpecFoundationCompiler(),
  compilerIntegrity: SPEC_COMPILER_INTEGRITY,
  buildIntegrity: computeIntegrity(specBuildBytes),
  proofKitIntegrity: computeIntegrity(specProofKitBytes),
};

// The first release that runs tests, of the same two archives.
export const specLockedTestingRelease: LockedRelease = {
  ...specLockedRelease,
  compiler: buildSpecFoundationCompiler('0.1.0-preview.4'),
  compilerIntegrity: buildSpecIntegrity('t'),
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

// The release of specLockedTestingRelease as the registry lists it.
export const specListedTestingRelease: ImportedToolchain = {
  ...specListedRelease,
  compiler: specLockedTestingRelease.compiler,
  compilerIntegrity: specLockedTestingRelease.compilerIntegrity,
};

// The compiler of specLockedRelease for a Mac, which has no proof kit, as a lockfile locks it beside specLockedRelease.
export const specLockedMacBuild: LockedBuild = {
  compiler: { ...specLockedRelease.compiler, target: 'aarch64-darwin' },
  compilerIntegrity: buildSpecIntegrity('m'),
  buildIntegrity: computeIntegrity(specMacBuildBytes),
  proofKitIntegrity: null,
};

// And as the registry lists it.
export const specListedMacBuild: ImportedToolchain = {
  ...specListedRelease,
  compiler: specLockedMacBuild.compiler,
  compilerIntegrity: specLockedMacBuild.compilerIntegrity,
  archives: {
    build: { integrity: specLockedMacBuild.buildIntegrity, sizeBytes: specMacBuildBytes.length },
    proofKit: null,
  },
};
