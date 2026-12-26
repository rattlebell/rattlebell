import type { ImportedToolchain } from '@rattlebell/contract/listed-toolchains';

import {
  buildZstdArchive,
  compilerBuildFixtureEntries,
  compilerProofKitFixtureEntries,
} from '@rattlebell/archive/archive.fixtures';
import { computeIntegrity } from '@rattlebell/archive/integrity';
import { buildSpecImportedToolchain } from '@rattlebell/contract/listed-toolchains.fixtures';

import { checkIdentity } from './checked-packages.fixtures.ts';

export const toolchainArchives = {
  'build': buildZstdArchive(compilerBuildFixtureEntries),
  'proof-kit': buildZstdArchive(compilerProofKitFixtureEntries),
};

const importedToolchain = buildSpecImportedToolchain({
  compiler: checkIdentity.compiler,
  importedAt: '2026-12-20T10:00:00.000Z',
  proofKit: {
    integrity: computeIntegrity(toolchainArchives['proof-kit']),
    sizeBytes: toolchainArchives['proof-kit'].length,
  },
});

// The toolchain of the spec check as the registry lists it, with the hashes of toolchainArchives.
export const listedToolchain: ImportedToolchain = {
  ...importedToolchain,
  archives: {
    ...importedToolchain.archives,
    build: { integrity: computeIntegrity(toolchainArchives.build), sizeBytes: toolchainArchives.build.length },
  },
};
