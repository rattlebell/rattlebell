import type { CompilerIdentity, CompilerPin, CompilerTarget } from '@rattlebell/contract/compilers';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { CompilerArchiveKind, ImportedToolchain, ListedToolchain } from '@rattlebell/contract/listed-toolchains';
import type { LockedCompilerToolchain } from '@rattlebell/contract/lockfile';
import type { Integrity } from '@rattlebell/contract/versions';

import { compilerArchiveNames } from '@rattlebell/archive/compiler-archive-rules';
import {
  compilerPinToRelease,
  DEFAULT_COMPILER_DISTRIBUTION,
  formatCompilerPin,
  formatCompilerText,
  isCompilerOfRelease,
  isSameCompiler,
} from '@rattlebell/contract/compilers';
import { findNewestInstallableToolchain, getToolchainIntegrities } from '@rattlebell/contract/listed-toolchains';
import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';

// The one target Rattle builds for, so the target of every toolchain bell installs.
const HOST_COMPILER_TARGET: CompilerTarget = 'x86_64-linux';

export const NO_TOOLCHAIN_LISTED_TEXT = 'The registry lists no toolchain that bell can install yet.';

const isToolchainOfPin = (toolchain: Pick<LockedCompilerToolchain, 'compiler'>, pin: CompilerPin): boolean =>
{
  return isCompilerOfRelease(toolchain.compiler, compilerPinToRelease(pin))
    && toolchain.compiler.target === HOST_COMPILER_TARGET;
};

// A toolchain the registry built itself has no archive bell installs, so the list counts as if it held none.
const listImportedToolchains = (toolchains: ListedToolchain[]): ImportedToolchain[] =>
{
  return toolchains.filter((toolchain) => toolchain.kind === 'imported');
};

// The locked entry while the pin picks it. Null asks the caller to read the list of the registry for
// lockListedToolchain.
export const findLockedToolchain = (
  locked: LockedCompilerToolchain | null,
  pin: CompilerPin,
): LockedCompilerToolchain | null =>
{
  return locked !== null && isToolchainOfPin(locked, pin) ? locked : null;
};

// null for a compiler of a distribution no project can pin.
const findCompilerPin = (compiler: CompilerIdentity): CompilerPin | null =>
{
  return compiler.distribution === DEFAULT_COMPILER_DISTRIBUTION
    ? formatCompilerPin({ distribution: compiler.distribution, name: compiler.version })
    : null;
};

// null when the list holds none bell can install.
export const findNewestToolchainPin = (toolchains: ListedToolchain[]): CompilerPin | null =>
{
  const toolchain = findNewestInstallableToolchain(toolchains, HOST_COMPILER_TARGET);

  return toolchain === null ? null : findCompilerPin(toolchain.compiler);
};

// The fix of an error for a toolchain the registry does not list.
export const formatToolchainChoiceFix = (toolchains: ListedToolchain[]): string =>
{
  const newestPin = findNewestToolchainPin(toolchains);

  if (newestPin === null)
  {
    return 'Run the command again once `bell toolchain ls` lists a toolchain.';
  }

  return `Install the newest toolchain with \`bell toolchain install ${newestPin}\`, or pick another from \`bell toolchain ls\`.`;
};

export const toLockedToolchain = (toolchain: ImportedToolchain): LockedCompilerToolchain =>
{
  return { compiler: toolchain.compiler, ...getToolchainIntegrities(toolchain) };
};

// The entry a lockfile takes for the pin from the list of the registry.
export const lockListedToolchain = (
  toolchains: ListedToolchain[],
  pin: CompilerPin,
): BellResult<LockedCompilerToolchain> =>
{
  const toolchain = listImportedToolchains(toolchains).find((candidate) => isToolchainOfPin(candidate, pin));

  if (toolchain === undefined)
  {
    return {
      success: false,
      error: {
        code: 'toolchain-not-found',
        message: `The registry lists no toolchain ${pin} that bell can install for ${HOST_COMPILER_TARGET}.`,
        fix: formatToolchainChoiceFix(toolchains),
      },
    };
  }

  return { success: true, value: toLockedToolchain(toolchain) };
};

export type PinnableToolchain = {
  pin: CompilerPin;
  toolchain: ImportedToolchain;
};

// Each pin once, in the order of the list. Of two commits of one version it stands for the one the project locks, else
// for the first, which lockListedToolchain takes.
export const listPinnableToolchains = (
  toolchains: ListedToolchain[],
  // Of the project, for whichever pin.
  locked: LockedCompilerToolchain | null,
): PinnableToolchain[] =>
{
  const toolchainByPin = new Map<CompilerPin, ImportedToolchain>();

  for (const toolchain of listImportedToolchains(toolchains))
  {
    const pin = findCompilerPin(toolchain.compiler);
    const isLocked = locked !== null && isSameCompiler(toolchain.compiler, locked.compiler);

    if (pin !== null && (isLocked || !toolchainByPin.has(pin)))
    {
      toolchainByPin.set(pin, toolchain);
    }
  }

  return [...toolchainByPin].map(([pin, toolchain]) => ({ pin: pin, toolchain: toolchain }));
};

export const formatArchiveText = (kind: CompilerArchiveKind, compiler: CompilerIdentity): string =>
{
  return `the ${compilerArchiveNames[kind]} of ${formatCompilerText(compiler)}`;
};

// null when the registry lists the integrity the lockfile locks.
export const findToolchainIntegrityError = (params: {
  // What the integrity is of, as the message names it.
  lockedText: string;
  lockedIntegrity: Integrity;
  listedIntegrity: Integrity;
}): BellError | null =>
{
  if (params.lockedIntegrity === params.listedIntegrity)
  {
    return null;
  }

  return {
    code: 'integrity-mismatch',
    message:
      `${LOCKFILE_FILE_NAME} locks ${params.lockedText} with the integrity ${params.lockedIntegrity}, but the registry lists ${params.listedIntegrity}.`,
    fix:
      `Check where ${LOCKFILE_FILE_NAME} got its integrity; remove its toolchain entry only once you trust the registry, then run the command again.`,
  };
};

// The entry of the registry for the locked compiler, whose build archive and executable must be the locked ones. null
// when the registry lists none.
export const findListedToolchain = (
  toolchains: ListedToolchain[],
  locked: LockedCompilerToolchain,
): BellResult<ImportedToolchain | null> =>
{
  const listed = listImportedToolchains(toolchains)
    .find((toolchain) => isSameCompiler(toolchain.compiler, locked.compiler));

  if (listed === undefined)
  {
    return { success: true, value: null };
  }

  const mismatch = findToolchainIntegrityError({
    lockedText: formatArchiveText('build', locked.compiler),
    lockedIntegrity: locked.buildIntegrity,
    listedIntegrity: listed.archives.build.integrity,
  }) ?? findToolchainIntegrityError({
    lockedText: `the compiler ${formatCompilerText(locked.compiler)}`,
    lockedIntegrity: locked.compilerIntegrity,
    listedIntegrity: listed.compilerIntegrity,
  });

  return mismatch === null ? { success: true, value: listed } : { success: false, error: mismatch };
};

// The locked toolchain with its proof kit, once the registry lists one for that very build.
export const addListedProofKit = (
  locked: LockedCompilerToolchain,
  toolchains: ListedToolchain[],
): BellResult<LockedCompilerToolchain> =>
{
  const listed = findListedToolchain(toolchains, locked);

  if (!listed.success)
  {
    return listed;
  }

  return { success: true, value: listed.value === null ? locked : toLockedToolchain(listed.value) };
};
