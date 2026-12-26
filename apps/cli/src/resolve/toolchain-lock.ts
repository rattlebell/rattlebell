import type { CompilerPin, CompilerTarget } from '@rattlebell/contract/compilers';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { ImportedToolchain, ListedToolchain } from '@rattlebell/contract/listed-toolchains';
import type { LockedCompilerToolchain } from '@rattlebell/contract/lockfile';

import {
  compilerPinToRelease,
  DEFAULT_COMPILER_DISTRIBUTION,
  formatCompilerPin,
  isCompilerOfRelease,
} from '@rattlebell/contract/compilers';
import { findNewestInstallableToolchain, getToolchainIntegrities } from '@rattlebell/contract/listed-toolchains';

type WantedToolchain = {
  pin: CompilerPin;
  target: CompilerTarget;
};

const isWantedToolchain = (
  toolchain: Pick<LockedCompilerToolchain, 'compiler'>,
  wanted: WantedToolchain,
): boolean =>
{
  return isCompilerOfRelease(toolchain.compiler, compilerPinToRelease(wanted.pin))
    && toolchain.compiler.target === wanted.target;
};

// The locked entry while the pin picks it. Null asks the caller to read the list of the registry for
// lockListedToolchain.
export const findLockedToolchain = (
  locked: LockedCompilerToolchain | null,
  wanted: WantedToolchain,
): LockedCompilerToolchain | null =>
{
  return locked !== null && isWantedToolchain(locked, wanted) ? locked : null;
};

const buildToolchainNotFoundError = (wanted: WantedToolchain, newest: ImportedToolchain | null): BellError =>
{
  const newestCompiler = newest?.compiler;

  if (newestCompiler?.distribution !== DEFAULT_COMPILER_DISTRIBUTION)
  {
    return {
      code: 'toolchain-not-found',
      message: `The registry lists no toolchain bell can install for ${wanted.target} yet.`,
      fix: 'Run the command again once the registry lists a toolchain in `bell toolchain ls`.',
    };
  }

  const newestPin = formatCompilerPin({ distribution: newestCompiler.distribution, name: newestCompiler.version });

  return {
    code: 'toolchain-not-found',
    message: `The registry lists no toolchain ${wanted.pin} that bell can install for ${wanted.target}.`,
    fix:
      `Install the newest toolchain with \`bell toolchain install ${newestPin}\`, or pick another from \`bell toolchain ls\`.`,
  };
};

// The entry a lockfile takes for the pin from the list of the registry. A toolchain the registry built itself has no
// archive bell installs, so the list answers as if it held none.
export const lockListedToolchain = (
  toolchains: ListedToolchain[],
  wanted: WantedToolchain,
): BellResult<LockedCompilerToolchain> =>
{
  const toolchain = toolchains
    .filter((candidate) => candidate.kind === 'imported')
    .find((candidate) => isWantedToolchain(candidate, wanted));

  if (toolchain === undefined)
  {
    const newest = findNewestInstallableToolchain(toolchains, wanted.target);

    return { success: false, error: buildToolchainNotFoundError(wanted, newest) };
  }

  return { success: true, value: { compiler: toolchain.compiler, ...getToolchainIntegrities(toolchain) } };
};
