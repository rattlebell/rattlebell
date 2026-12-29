import { dirname } from 'node:path';

import type { CompilerIdentity, CompilerTarget } from '@rattlebell/contract/compilers';
import type { BellResult } from '@rattlebell/contract/errors';

import { computeIntegrity } from '@rattlebell/archive/integrity';
import { integrityToHexDigest } from '@rattlebell/contract/versions';

import { createFolder } from './file-system.ts';
import { runInClaimedFolder, takeFolderClaim } from './folder-claim.ts';

// A pin can name more than one previously packed build. Hold all its folders for this target together, including
// files the proof kit shares with the build. Keep the claim beside the store, where a long pin still fits.
const claimPath = (rootFolderPath: string, pin: string, target: CompilerTarget): string =>
{
  const sum = computeIntegrity(Buffer.from(`${pin}@${target}`));

  return `${rootFolderPath}-${integrityToHexDigest(sum)}`;
};

const takeSharedClaim = async (path: string): Promise<BellResult<() => Promise<void>>> =>
{
  const parent = await createFolder({ folderPath: dirname(path) });

  if (!parent.success)
  {
    return parent;
  }

  return takeFolderClaim({
    folderPath: path,
    shared: true,
    held: {
      code: 'toolchain-busy',
      holderClause: 'Another bell removes this toolchain',
      rerunText: 'the same command',
    },
  });
};

// One store per command or protocol call. A command may open the same toolchain more than once, or several at once.
// Hold it from the first install or use until the last compiler process of that command has finished.
export const createCompilerClaims = (rootFolderPath: string) =>
{
  const pending = new Map<string, Promise<BellResult<() => Promise<void>>>>();

  return {
    hold: async (compiler: CompilerIdentity): Promise<BellResult<null>> =>
    {
      const pin = `${compiler.distribution}@${compiler.version ?? compiler.commit}`;
      const path = claimPath(rootFolderPath, pin, compiler.target);
      const claim = pending.get(path) ?? takeSharedClaim(path);

      pending.set(path, claim);
      const held = await claim;

      return held.success ? { success: true, value: null } : held;
    },
    release: async (): Promise<void> =>
    {
      for (const claim of pending.values())
      {
        const held = await claim;

        if (held.success)
        {
          await held.value();
        }
      }

      pending.clear();
    },
  };
};

export const runRemovingToolchain = async <T>(params: {
  rootFolderPath: string;
  pin: string;
  target: CompilerTarget;
  run: () => Promise<BellResult<T>>;
}): Promise<BellResult<T>> =>
{
  return runInClaimedFolder({
    folderPath: claimPath(params.rootFolderPath, params.pin, params.target),
    held: {
      code: 'toolchain-busy',
      holderClause: 'Another bell uses this toolchain',
      rerunText: 'the same command',
    },
    run: params.run,
  });
};
