import type { CompilerIdentity, CompilerPin, CompilerTarget } from '@rattlebell/contract/compilers';
import type { BellResult } from '@rattlebell/contract/errors';
import type { ListedToolchain } from '@rattlebell/contract/listed-toolchains';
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

// null for a compiler of a distribution no project can pin.
export const findCompilerPin = (compiler: CompilerIdentity): CompilerPin | null =>
{
  return compiler.distribution === DEFAULT_COMPILER_DISTRIBUTION
    ? formatCompilerPin({ distribution: compiler.distribution, name: compiler.version })
    : null;
};

// null when the list holds none bell can install.
export const findNewestToolchainPin = (toolchains: ListedToolchain[], target: CompilerTarget): CompilerPin | null =>
{
  const toolchain = findNewestInstallableToolchain(toolchains, target);

  return toolchain === null ? null : findCompilerPin(toolchain.compiler);
};

// The fix of an error for a toolchain the registry does not list.
export const formatToolchainChoiceFix = (toolchains: ListedToolchain[], target: CompilerTarget): string =>
{
  const newestPin = findNewestToolchainPin(toolchains, target);

  if (newestPin === null)
  {
    return 'Run the command again once `bell toolchain ls` lists a toolchain.';
  }

  return `Install the newest toolchain with \`bell toolchain install ${newestPin}\`, or pick another from \`bell toolchain ls\`.`;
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
    return {
      success: false,
      error: {
        code: 'toolchain-not-found',
        message: `The registry lists no toolchain ${wanted.pin} that bell can install for ${wanted.target}.`,
        fix: formatToolchainChoiceFix(toolchains, wanted.target),
      },
    };
  }

  return { success: true, value: { compiler: toolchain.compiler, ...getToolchainIntegrities(toolchain) } };
};
