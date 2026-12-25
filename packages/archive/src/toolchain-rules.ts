import type { ArchiveEntry, ArchiveRules } from './rules.ts';

import { buildServedArchiveFixFormatter, compilerArchiveRules } from './compiler-archive-rules.ts';
import { stripDirectorySlash } from './rules.ts';

export const TOOLCHAIN_COMPILER_PATH = 'build/rattle';

const TOOLCHAIN_ROOT_FILE_PATHS = [TOOLCHAIN_COMPILER_PATH, 'LICENSE', 'NOTICE'];
const TOOLCHAIN_DIRECTORY_PATHS = ['build', 'library'];
const TOOLCHAIN_LIBRARY_PREFIX = 'library/';

const findToolchainEntryFault = (entry: ArchiveEntry): string | null =>
{
  const path = stripDirectorySlash(entry.path);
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
  canHoldSiblingLinks: false,
  findEntryFault: findToolchainEntryFault,
  limits: compilerArchiveRules.build.limits,
  formatFix: buildServedArchiveFixFormatter({
    archiveKind: 'toolchain',
    fallback: 'meanwhile, RATTLE_HOME still points bell at a Rattle toolchain you installed yourself.',
  }),
};
