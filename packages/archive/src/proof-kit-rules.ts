import type { ArchiveEntry, ArchiveRules } from './rules.ts';

import { buildServedArchiveFixFormatter, compilerArchiveRules } from './compiler-archive-rules.ts';
import { stripDirectorySlash } from './rules.ts';

const TOOLCHAIN_COMPILER_PATH = 'build/rattle';
const PROOF_KIT_BUILD_DIRECTORY_PATH = 'build';
const PROOF_KIT_CHECKED_DIRECTORY_PATH = 'build/checked';

// The mode of every file stays as the archive holds it: sources keep their git mode, and Bazel writes its records
// with the execute bit.
const findProofKitEntryFault = (entry: ArchiveEntry): string | null =>
{
  const path = stripDirectorySlash(entry.path);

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
  limits: compilerArchiveRules['proof-kit'].limits,
  formatFix: buildServedArchiveFixFormatter({
    archiveKind: 'proof kit',
    fallback:
      'meanwhile, bell check runs with RATTLE_HOME set to a checkout of the Rattle repository with recorded results.',
  }),
};
