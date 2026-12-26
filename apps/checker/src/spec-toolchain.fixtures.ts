import type { ListedArchive } from '@rattlebell/contract/listed-toolchains';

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

const listArchive = (bytes: Buffer): ListedArchive =>
{
  return { integrity: computeIntegrity(bytes), sizeBytes: bytes.length };
};

// The toolchain of the spec check as the registry lists it, with the hashes of toolchainArchives.
export const listedToolchain = buildSpecImportedToolchain({
  compiler: checkIdentity.compiler,
  importedAt: '2026-12-20T10:00:00.000Z',
  build: listArchive(toolchainArchives.build),
  proofKit: listArchive(toolchainArchives['proof-kit']),
});
