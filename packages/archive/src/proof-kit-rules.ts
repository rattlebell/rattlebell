import {
  PROOF_KIT_ARCHIVE_COMPRESSED_MAX_BYTES,
  PROOF_KIT_ARCHIVE_FILE_MAX_COUNT,
  PROOF_KIT_ARCHIVE_UNPACKED_MAX_BYTES,
} from '@rattlebell/contract/limits';

import type { ArchiveEntry, ArchiveRules } from './rules.ts';

import { buildServedArchiveFixFormatter } from './compiler-archive-rules.ts';
import { TOOLCHAIN_COMPILER_PATH } from './toolchain-rules.ts';

const PROOF_KIT_BUILD_DIRECTORY_PATH = 'build';
const PROOF_KIT_CHECKED_DIRECTORY_PATH = 'build/checked';

// Where a kit carries the files of the model of x86 the module of Rattle reads, which stand beside the module in a
// checkout. A build in a kit names this folder to Bazel as X86_MODEL.
export const PROOF_KIT_X86_MODEL_PATH = 'x86-model';

// Where a kit carries the downloads of Bazel; a build without the network needs both.
export const PROOF_KIT_MODULE_LOCKFILE_PATH = 'offline/MODULE.bazel.lock';
export const PROOF_KIT_REPOSITORY_CACHE_PATH = 'offline/repository-cache';

// The mode of every file stays as the archive holds it: sources keep their git mode, and Bazel writes its records
// with the execute bit.
const findProofKitEntryFault = (entry: ArchiveEntry): string | null =>
{
  const path = entry.path.endsWith('/') ? entry.path.slice(0, -1) : entry.path;

  if (path === TOOLCHAIN_COMPILER_PATH)
  {
    return `the compiler ${TOOLCHAIN_COMPILER_PATH} comes from the toolchain, not the proof kit`;
  }

  if (path === PROOF_KIT_BUILD_DIRECTORY_PATH || path === PROOF_KIT_CHECKED_DIRECTORY_PATH)
  {
    return null;
  }

  if (path.startsWith(`${PROOF_KIT_CHECKED_DIRECTORY_PATH}/`))
  {
    return null;
  }

  if (path.startsWith(`${PROOF_KIT_BUILD_DIRECTORY_PATH}/`))
  {
    return 'only build/checked/ of a proof kit may stand under build/';
  }

  return null;
};

export const proofKitArchiveRules: ArchiveRules = {
  compression: 'zstd',
  canHoldSiblingLinks: false,
  findEntryFault: findProofKitEntryFault,
  limits: {
    compressedMaxBytes: PROOF_KIT_ARCHIVE_COMPRESSED_MAX_BYTES,
    unpackedMaxBytes: PROOF_KIT_ARCHIVE_UNPACKED_MAX_BYTES,
    entryMaxCount: PROOF_KIT_ARCHIVE_FILE_MAX_COUNT,
  },
  formatFix: buildServedArchiveFixFormatter({
    archiveKind: 'proof kit',
    fallback:
      'meanwhile, bell check runs with RATTLE_HOME set to a checkout of the Rattle repository with recorded results.',
  }),
};
