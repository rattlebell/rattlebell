import {
  TOOLCHAIN_ARCHIVE_COMPRESSED_MAX_BYTES,
  TOOLCHAIN_ARCHIVE_FILE_MAX_COUNT,
  TOOLCHAIN_ARCHIVE_UNPACKED_MAX_BYTES,
} from '@rattlebell/contract/limits';

import type { ArchiveEntry, ArchiveRefusal, ArchiveRules } from './rules.ts';

export const TOOLCHAIN_COMPILER_PATH = 'build/rattle';

const TOOLCHAIN_ROOT_FILE_PATHS = [TOOLCHAIN_COMPILER_PATH, 'LICENSE', 'NOTICE'];
const TOOLCHAIN_DIRECTORY_PATHS = ['build', 'library'];
const TOOLCHAIN_LIBRARY_PREFIX = 'library/';
// Where the archive of a tested toolchain holds everything of its port but the entry point.
const TESTED_TOOLCHAIN_PORT_PATH = 'port';

// The fix of an archive the registry served, which only the maintainers of rattlebell can mend.
export const buildServedArchiveFixFormatter = (params: {
  archiveKind: string;
  fallback: string;
}): (refusal: ArchiveRefusal) => string =>
{
  const reportToMaintainers =
    `report the ${params.archiveKind} and this message to the maintainers of rattlebell; ${params.fallback}`;

  return (refusal: ArchiveRefusal): string =>
  {
    switch (refusal.kind)
    {
      case 'integrity-mismatch':
      case 'longer-than-expected':
        return `The registry served a ${params.archiveKind} archive that does not match its integrity: run the same command again, and if it still differs, ${reportToMaintainers}`;
      case 'entries-missing':
        return `The registry served a ${params.archiveKind} archive that lacks paths a ${params.archiveKind} must hold: ${reportToMaintainers}`;
      case 'entry-refused':
      case 'too-many-entries':
      case 'unpacked-too-large':
      case 'compressed-too-large':
      case 'decompressed-too-large':
      case 'unreadable':
        return `The registry served a ${params.archiveKind} archive outside the rules of a ${params.archiveKind}: ${reportToMaintainers}`;
    }
  };
};

const findToolchainEntryFault = (entry: ArchiveEntry): string | null =>
{
  const path = entry.path.endsWith('/') ? entry.path.slice(0, -1) : entry.path;
  const inLibrary = path.startsWith(TOOLCHAIN_LIBRARY_PREFIX);

  if (entry.kind === 'directory')
  {
    return inLibrary || TOOLCHAIN_DIRECTORY_PATHS.includes(path)
      ? null
      : 'it is a folder outside build/ and library/ of a toolchain';
  }

  if (!inLibrary && !TOOLCHAIN_ROOT_FILE_PATHS.includes(path))
  {
    return 'its path is outside the allowlist of a toolchain';
  }

  if (path === TOOLCHAIN_COMPILER_PATH)
  {
    return entry.isExecutable ? null : `the compiler ${TOOLCHAIN_COMPILER_PATH} is not executable`;
  }

  return entry.isExecutable ? 'only the compiler of a toolchain may be executable' : null;
};

export const toolchainArchiveRules: ArchiveRules = {
  compression: 'gzip',
  findEntryFault: findToolchainEntryFault,
  limits: {
    compressedMaxBytes: TOOLCHAIN_ARCHIVE_COMPRESSED_MAX_BYTES,
    unpackedMaxBytes: TOOLCHAIN_ARCHIVE_UNPACKED_MAX_BYTES,
    entryMaxCount: TOOLCHAIN_ARCHIVE_FILE_MAX_COUNT,
  },
  formatFix: buildServedArchiveFixFormatter({
    archiveKind: 'toolchain',
    fallback: 'meanwhile, RATTLE_HOME still points bell at a Rattle toolchain you installed yourself.',
  }),
};

const findTestedToolchainEntryFault = (entry: ArchiveEntry): string | null =>
{
  const path = entry.path.endsWith('/') ? entry.path.slice(0, -1) : entry.path;
  const isPortFolder = entry.kind === 'directory' && path === TESTED_TOOLCHAIN_PORT_PATH;

  if (isPortFolder || path.startsWith(`${TESTED_TOOLCHAIN_PORT_PATH}/`))
  {
    return null;
  }

  return findToolchainEntryFault(entry);
};

// The archive of a tested toolchain is a RATTLE_HOME like that of a verified one: build/rattle takes the same arguments
// of `rattle build` and leaves the executable of the target at --output. How a port gets there, such as through C and
// clang, is its own matter: build/rattle is its entry point and may start the programs under port/, whose files keep
// their modes.
export const testedToolchainArchiveRules: ArchiveRules = {
  compression: 'gzip',
  findEntryFault: findTestedToolchainEntryFault,
  limits: toolchainArchiveRules.limits,
  formatFix: buildServedArchiveFixFormatter({
    archiveKind: 'tested toolchain',
    fallback: 'meanwhile, `bell build` without --target builds with the verified toolchain.',
  }),
};
