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

const REPORT_TO_MAINTAINERS =
  'report the toolchain and this message to the maintainers of rattlebell; meanwhile, RATTLE_HOME still points bell at a Rattle toolchain you installed yourself.';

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

const formatToolchainFix = (refusal: ArchiveRefusal): string =>
{
  if (refusal.kind === 'integrity-mismatch')
  {
    return `The registry served a toolchain archive that does not match its integrity: run the same command again, and if it still differs, ${REPORT_TO_MAINTAINERS}`;
  }

  return `The registry served a toolchain archive outside the rules of a toolchain: ${REPORT_TO_MAINTAINERS}`;
};

export const toolchainArchiveRules: ArchiveRules = {
  findEntryFault: findToolchainEntryFault,
  limits: {
    compressedMaxBytes: TOOLCHAIN_ARCHIVE_COMPRESSED_MAX_BYTES,
    unpackedMaxBytes: TOOLCHAIN_ARCHIVE_UNPACKED_MAX_BYTES,
    entryMaxCount: TOOLCHAIN_ARCHIVE_FILE_MAX_COUNT,
  },
  formatFix: formatToolchainFix,
};
