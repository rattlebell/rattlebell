import type { CompilerIdentity } from './compilers.ts';
import type { ImportedToolchain, ListedArchive, ListedToolchain, ToolchainBuild } from './listed-toolchains.ts';
import type { Integrity } from './versions.ts';

import { buildSpecAnthropicCompiler } from './compilers.fixtures.ts';
import { integritySchema } from './versions.ts';

// A letter of base64 gives an integrity of its own.
export const buildSpecIntegrity = (letter: string): Integrity =>
{
  return integritySchema.parse(`sha256-${letter.repeat(42)}A=`);
};

export const SPEC_COMPILER_INTEGRITY = buildSpecIntegrity('c');
export const SPEC_BUILD_ARCHIVE: ListedArchive = { integrity: buildSpecIntegrity('b'), sizeBytes: 90_000_000 };
export const SPEC_PROOF_KIT_ARCHIVE: ListedArchive = { integrity: buildSpecIntegrity('p'), sizeBytes: 200_000_000 };

export const specIntegrities = {
  compilerIntegrity: SPEC_COMPILER_INTEGRITY,
  buildIntegrity: SPEC_BUILD_ARCHIVE.integrity,
  proofKitIntegrity: SPEC_PROOF_KIT_ARCHIVE.integrity,
};

export const buildSpecToolchainBuild = (id: string, finishedAt = '2026-12-21T10:00:00.000Z'): ToolchainBuild =>
{
  return { id: id, availabilityZone: 'zone-a', cpuModel: 'Test CPU', finishedAt: finishedAt };
};

export const specBuiltToolchain: ListedToolchain = {
  kind: 'built',
  compiler: buildSpecAnthropicCompiler(),
  archive: { integrity: buildSpecIntegrity('t'), sizeBytes: 104_857_600 },
  builds: [buildSpecToolchainBuild('run-1'), buildSpecToolchainBuild('run-2')],
  verifiedAt: '2026-12-19T10:00:00.000Z',
};

// A toolchain imported from a release, whose rebuild has not finished.
export const buildSpecImportedToolchain = (params: {
  compiler: CompilerIdentity;
  importedAt: string;
  // SPEC_BUILD_ARCHIVE when left out.
  build?: ListedArchive;
  // null lists the toolchain without a kit.
  proofKit: ListedArchive | null;
}): ImportedToolchain =>
{
  return {
    kind: 'imported',
    compiler: params.compiler,
    compilerIntegrity: SPEC_COMPILER_INTEGRITY,
    archives: { build: params.build ?? SPEC_BUILD_ARCHIVE, proofKit: params.proofKit },
    upstreamArchive: {
      url: 'https://github.com/rattle-foundation/rattle/releases/download/release.tar.zst',
      integrity: buildSpecIntegrity('u'),
      sizeBytes: 313_338_740,
    },
    importedAt: params.importedAt,
    rebuild: null,
  };
};
