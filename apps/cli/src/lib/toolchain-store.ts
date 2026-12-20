import { join } from 'node:path';

import type { LockedToolchain } from '@rattlebell/contract/lockfile';

import { toolchainArchiveRules } from '@rattlebell/archive/toolchain-rules';
import { integrityToHexDigest } from '@rattlebell/contract/versions';

import type { StoreFolders, UnpackedArchiveStore } from './unpacked-archive-store.ts';

import { createStoreFolders, createUnpackedArchiveStore } from './unpacked-archive-store.ts';

// The global store of unpacked Rattle toolchains, one folder per target, commit, and archive integrity; each folder
// is a RATTLE_HOME. Nothing is written inside the folder.
export type ToolchainStore = UnpackedArchiveStore<LockedToolchain>;

// The proof kits of the toolchains, one whole Rattle tree prepared for a verified build per toolchain, keyed as the
// toolchain it belongs to. No command installs one yet, so the store has no add.
export type ProofKitFolders = StoreFolders<LockedToolchain>;

export const TOOLCHAINS_FOLDER_NAME = 'toolchains';

export const PROOF_KITS_FOLDER_NAME = 'proof-kits';

// The integrity names the folder in hex, because base64 holds `/` and differs by case, which a case-insensitive file
// system folds.
const toToolchainFolderPath = (key: LockedToolchain): string =>
{
  return join(key.target, key.rattle, integrityToHexDigest(key.integrity));
};

export const createToolchainStore = (rootFolderPath: string): ToolchainStore =>
{
  return createUnpackedArchiveStore<LockedToolchain>({
    rootFolderPath: rootFolderPath,
    rules: toolchainArchiveRules,
    toRelativeFolderPath: toToolchainFolderPath,
  });
};

export const createProofKitFolders = (rootFolderPath: string): ProofKitFolders =>
{
  return createStoreFolders<LockedToolchain>({
    rootFolderPath: rootFolderPath,
    toRelativeFolderPath: toToolchainFolderPath,
  });
};
