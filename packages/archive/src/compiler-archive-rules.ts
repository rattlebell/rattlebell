import type { CompilerArchiveKind } from '@rattlebell/contract/listed-toolchains';

import {
  PROOF_KIT_ARCHIVE_COMPRESSED_MAX_BYTES,
  PROOF_KIT_ARCHIVE_FILE_MAX_COUNT,
  PROOF_KIT_ARCHIVE_UNPACKED_MAX_BYTES,
  TOOLCHAIN_ARCHIVE_COMPRESSED_MAX_BYTES,
  TOOLCHAIN_ARCHIVE_FILE_MAX_COUNT,
  TOOLCHAIN_ARCHIVE_UNPACKED_MAX_BYTES,
} from '@rattlebell/contract/limits';

import type { ArchiveEntry, ArchiveRefusal, ArchiveRules } from './rules.ts';

// Both relative to the folder of a release.
export const RELEASE_COMPILER_PATH = 'rattle';
export const RELEASE_PROOF_KIT_FOLDER_PATH = 'prove';

// The fix of an archive the registry served, which only the maintainers of rattlebell can mend.
const buildServedArchiveFixFormatter = (archiveName: string): (refusal: ArchiveRefusal) => string =>
{
  const reportToMaintainers =
    `report the ${archiveName} and this message to the maintainers of rattlebell; meanwhile, pin another release that \`bell toolchain ls\` lists.`;

  return (refusal: ArchiveRefusal): string =>
  {
    switch (refusal.kind)
    {
      case 'integrity-mismatch':
      case 'longer-than-expected':
        return `The registry served a ${archiveName} archive that does not match its integrity: run the same command again, and if it still differs, ${reportToMaintainers}`;
      case 'entry-refused':
      case 'too-many-entries':
      case 'manifest-too-large':
      case 'unpacked-too-large':
      case 'compressed-too-large':
      case 'decompressed-too-large':
      case 'unreadable':
        return `The registry served a ${archiveName} archive outside the rules of a ${archiveName}: ${reportToMaintainers}`;
    }
  };
};

const isAtOrBelowPath = (entryPath: string, path: string): boolean =>
{
  return `${entryPath}/`.startsWith(`${path}/`);
};

const findBuildEntryFault = (entry: ArchiveEntry): string | null =>
{
  if (isAtOrBelowPath(entry.path, RELEASE_PROOF_KIT_FOLDER_PATH))
  {
    return `it stands in ${RELEASE_PROOF_KIT_FOLDER_PATH}/, which the proof kit alone holds`;
  }

  const isCompiler = entry.path === RELEASE_COMPILER_PATH && entry.kind === 'file' && entry.isExecutable;

  if (isAtOrBelowPath(entry.path, RELEASE_COMPILER_PATH) && !isCompiler)
  {
    return `the compiler ${RELEASE_COMPILER_PATH} is no executable file`;
  }

  return null;
};

const findProofKitEntryFault = (entry: ArchiveEntry): string | null =>
{
  if (!isAtOrBelowPath(entry.path, RELEASE_PROOF_KIT_FOLDER_PATH))
  {
    return `it stands outside ${RELEASE_PROOF_KIT_FOLDER_PATH}/, the one folder a proof kit holds`;
  }

  if (entry.path === RELEASE_PROOF_KIT_FOLDER_PATH && entry.kind !== 'directory')
  {
    return `${RELEASE_PROOF_KIT_FOLDER_PATH} is no folder`;
  }

  return null;
};

// What a message calls each archive: the build archive is the toolchain, since it is all a project needs to build.
export const compilerArchiveNames: Record<CompilerArchiveKind, string> = {
  'build': 'toolchain',
  'proof-kit': 'proof kit',
};

// The two archives of a Rattle Foundation release. Both unpack into one folder, which is then the release as published,
// so no path may stand in both. The integrity a project locks decides everything else, since the next release may hold
// other files.
export const compilerArchiveRules = {
  build: {
    compression: 'zstd',
    canHoldSiblingLinks: true,
    findEntryFault: findBuildEntryFault,
    limits: {
      compressedMaxBytes: TOOLCHAIN_ARCHIVE_COMPRESSED_MAX_BYTES,
      unpackedMaxBytes: TOOLCHAIN_ARCHIVE_UNPACKED_MAX_BYTES,
      entryMaxCount: TOOLCHAIN_ARCHIVE_FILE_MAX_COUNT,
    },
    formatFix: buildServedArchiveFixFormatter(compilerArchiveNames.build),
  },
  'proof-kit': {
    compression: 'zstd',
    canHoldSiblingLinks: false,
    findEntryFault: findProofKitEntryFault,
    limits: {
      compressedMaxBytes: PROOF_KIT_ARCHIVE_COMPRESSED_MAX_BYTES,
      unpackedMaxBytes: PROOF_KIT_ARCHIVE_UNPACKED_MAX_BYTES,
      entryMaxCount: PROOF_KIT_ARCHIVE_FILE_MAX_COUNT,
    },
    formatFix: buildServedArchiveFixFormatter(compilerArchiveNames['proof-kit']),
  },
} as const satisfies Record<CompilerArchiveKind, ArchiveRules>;
