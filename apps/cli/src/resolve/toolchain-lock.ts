import type { CompilerIdentity, CompilerPin } from '@rattlebell/contract/compilers';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { CompilerArchiveKind, ImportedToolchain, ListedToolchain } from '@rattlebell/contract/listed-toolchains';
import type { LockedCompilerToolchain, LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { Integrity } from '@rattlebell/contract/versions';

import { compilerArchiveNames } from '@rattlebell/archive/compiler-archive-rules';
import {
  compilerPinToRelease,
  compilerTargetTexts,
  DEFAULT_COMPILER_DISTRIBUTION,
  formatCompilerPin,
  formatCompilerText,
  isCompilerOfRelease,
  isSameCompiler,
  PROVING_COMPILER_TARGET,
} from '@rattlebell/contract/compilers';
import { findNewestInstallableToolchain, getToolchainIntegrities } from '@rattlebell/contract/listed-toolchains';
import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';

export const NO_TOOLCHAIN_LISTED_TEXT = 'The registry lists no toolchain that bell can install yet.';

const isToolchainOfPin = (toolchain: Pick<LockedCompilerToolchain, 'compiler'>, pin: CompilerPin): boolean =>
{
  return isCompilerOfRelease(toolchain.compiler, compilerPinToRelease(pin))
    && toolchain.compiler.target === PROVING_COMPILER_TARGET;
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
  const toolchain = findNewestInstallableToolchain(toolchains, PROVING_COMPILER_TARGET);

  return toolchain === null ? null : findCompilerPin(toolchain.compiler);
};

const toMacCompiler = (compiler: CompilerIdentity): CompilerIdentity =>
{
  return { ...compiler, target: 'aarch64-darwin' };
};

// The locked entry for a Mac while it is of the very compiler the project pins.
export const findLockedMacToolchain = (
  lockfile: Pick<LockfileFormat2, 'macToolchain'> | null,
  compiler: CompilerIdentity,
): LockedCompilerToolchain | null =>
{
  const locked = lockfile?.macToolchain;

  return locked !== undefined && isSameCompiler(locked.compiler, toMacCompiler(compiler)) ? locked : null;
};

// What the registry lists of the very compiler for a Mac; null while it lists none.
export const findListedMacToolchain = (
  toolchains: ListedToolchain[],
  compiler: CompilerIdentity,
): ImportedToolchain | null =>
{
  const macCompiler = toMacCompiler(compiler);

  return listImportedToolchains(toolchains)
    .find((toolchain) => isSameCompiler(toolchain.compiler, macCompiler)) ?? null;
};

// The newest release the list holds for a Mac and for x86-64 Linux alike, since a project locks the second in any case.
export const findNewestMacToolchainPin = (toolchains: ListedToolchain[]): CompilerPin | null =>
{
  return findNewestToolchainPin(
    toolchains.filter((toolchain) => findListedMacToolchain(toolchains, toolchain.compiler) !== null),
  );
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

// For a compiler the registry lists none of for a Mac; null where it lists no toolchain for a Mac at all.
export const buildMacToolchainNotListedError = (compiler: CompilerIdentity | null, fix: string): BellError =>
{
  const pinText = compiler === null ? '' : ` of ${formatCompilerText(compiler)}`;

  return {
    code: 'toolchain-not-found',
    message: `The registry lists no toolchain${pinText} for ${compilerTargetTexts['aarch64-darwin']}.`,
    fix: fix,
  };
};

// What a command says once it saved a lockfile without the toolchain for a Mac that the one before held, although the
// project still pins a compiler; else null.
export const formatLostMacToolchain = (previous: LockfileFormat2 | null, saved: LockfileFormat2): string | null =>
{
  if (previous?.macToolchain === undefined || saved.macToolchain !== undefined || saved.toolchain === undefined)
  {
    return null;
  }

  return `The registry lists no toolchain of ${formatCompilerText(saved.toolchain.compiler)} for ${
    compilerTargetTexts['aarch64-darwin']
  }, so ${LOCKFILE_FILE_NAME} locks none any more.`;
};

// The lockfile with these toolchains in place of its own, in the format that goes with them. Without a toolchain of the
// pin it takes none for a Mac either.
export const lockToolchains = (
  lockfile: LockfileFormat2,
  toolchains: { toolchain: LockedCompilerToolchain | null; macToolchain: LockedCompilerToolchain | null; },
): LockfileFormat2 =>
{
  const { toolchain, macToolchain } = toolchains;
  const graph: Pick<LockfileFormat2, 'overrides' | 'packages'> = { packages: lockfile.packages };

  if (lockfile.overrides !== undefined)
  {
    graph.overrides = lockfile.overrides;
  }

  if (toolchain === null)
  {
    return { formatVersion: 2, ...graph };
  }

  return macToolchain === null
    ? { formatVersion: 2, toolchain: toolchain, ...graph }
    : { formatVersion: 3, toolchain: toolchain, macToolchain: macToolchain, ...graph };
};

export const toLockedToolchain = (toolchain: ImportedToolchain): LockedCompilerToolchain =>
{
  return { compiler: toolchain.compiler, ...getToolchainIntegrities(toolchain) };
};

// The toolchain that builds a published version on a Mac. The very release that proved it is known to accept its source,
// so a newer one stands in only where that one has none for a Mac.
export const findMacBuildToolchain = (
  toolchains: ListedToolchain[],
  provedWith: CompilerIdentity,
): LockedCompilerToolchain | null =>
{
  // Not findNewestMacToolchainPin: nothing here locks a toolchain of x86-64 Linux beside it.
  const toolchain = findListedMacToolchain(toolchains, provedWith)
    ?? findNewestInstallableToolchain(toolchains, 'aarch64-darwin');

  return toolchain === null ? null : toLockedToolchain(toolchain);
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
        message: `The registry lists no toolchain ${pin} that bell can install for ${PROVING_COMPILER_TARGET}.`,
        fix: formatToolchainChoiceFix(toolchains),
      },
    };
  }

  return { success: true, value: toLockedToolchain(toolchain) };
};

export type PinnableToolchain = {
  pin: CompilerPin;
  toolchain: ImportedToolchain;
  // Of the same compiler; null while the registry lists none.
  macToolchain: ImportedToolchain | null;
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

  const provingToolchains = listImportedToolchains(toolchains)
    .filter((toolchain) => toolchain.compiler.target === PROVING_COMPILER_TARGET);

  for (const toolchain of provingToolchains)
  {
    const pin = findCompilerPin(toolchain.compiler);
    const isLocked = locked !== null && isSameCompiler(toolchain.compiler, locked.compiler);

    if (pin !== null && (isLocked || !toolchainByPin.has(pin)))
    {
      toolchainByPin.set(pin, toolchain);
    }
  }

  return [...toolchainByPin].map(([pin, toolchain]) =>
  {
    return {
      pin: pin,
      toolchain: toolchain,
      macToolchain: findListedMacToolchain(toolchains, toolchain.compiler),
    };
  });
};

// The newest among the pins whose toolchain has a proof kit, without which bell check proves nothing.
export const findNewestProvingToolchainPin = (toolchains: ListedToolchain[]): CompilerPin | null =>
{
  const toolchainsWithProofKit = listPinnableToolchains(toolchains, null)
    .map((entry) => entry.toolchain)
    .filter((toolchain) => toolchain.archives.proofKit !== null);

  return findNewestToolchainPin(toolchainsWithProofKit);
};

// For a person. It names the target of a toolchain for a Mac alone, since the other one goes without saying.
export const formatToolchainText = (compiler: CompilerIdentity): string =>
{
  return compiler.target === PROVING_COMPILER_TARGET
    ? formatCompilerText(compiler)
    : `${formatCompilerText(compiler)} for ${compilerTargetTexts[compiler.target]}`;
};

export const formatArchiveText = (kind: CompilerArchiveKind, compiler: CompilerIdentity): string =>
{
  return `the ${compilerArchiveNames[kind]} of ${formatToolchainText(compiler)}`;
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
    lockedText: `the compiler ${formatToolchainText(locked.compiler)}`,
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
