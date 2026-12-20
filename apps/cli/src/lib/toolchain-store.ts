import { join } from 'node:path';

import type { LockedToolchain } from '@rattlebell/contract/lockfile';

import { toolchainArchiveRules } from '@rattlebell/archive/toolchain-rules';
import { integrityToHexDigest } from '@rattlebell/contract/versions';

import type { UnpackedArchiveStore } from './unpacked-archive-store.ts';

import { createUnpackedArchiveStore } from './unpacked-archive-store.ts';

// The global store of unpacked Rattle toolchains, one folder per target, commit, and archive integrity; each folder
// is a RATTLE_HOME. The integrity names the folder in hex, because base64 holds `/` and differs by case, which a
// case-insensitive file system folds. Nothing is written inside the folder.
export type ToolchainStore = UnpackedArchiveStore<LockedToolchain>;

export const TOOLCHAINS_FOLDER_NAME = 'toolchains';

export const createToolchainStore = (rootFolderPath: string): ToolchainStore =>
{
  return createUnpackedArchiveStore<LockedToolchain>({
    rootFolderPath: rootFolderPath,
    rules: toolchainArchiveRules,
    toRelativeFolderPath: (key) =>
    {
      return join(key.target, key.rattle, integrityToHexDigest(key.integrity));
    },
  });
};
