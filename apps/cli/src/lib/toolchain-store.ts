import { join } from 'node:path';

import type { LockedTestedToolchain, LockedToolchain } from '@rattlebell/contract/lockfile';
import type { IndexToolchain } from '@rattlebell/contract/toolchains';

import { proofKitArchiveRules } from '@rattlebell/archive/proof-kit-rules';
import { testedToolchainArchiveRules, toolchainArchiveRules } from '@rattlebell/archive/toolchain-rules';
import { integrityToHexDigest } from '@rattlebell/contract/versions';

import type {
  FreeDiskBytesLoader,
  ReplacingArchiveStore,
  ReplacingArchiveStoreReader,
  UnpackedArchiveStore,
} from './unpacked-archive-store.ts';

import { loadFreeDiskBytes } from './file-system.ts';
import { createReplacingArchiveStore, createUnpackedArchiveStore } from './unpacked-archive-store.ts';

// The global store of unpacked Rattle toolchains, one folder per target, commit, and archive integrity; each folder
// is a RATTLE_HOME. Nothing is written inside the folder.
export type ToolchainStore = UnpackedArchiveStore<LockedToolchain>;

// The global store of unpacked tested toolchains, laid out as ToolchainStore beside it, so no command that looks for a
// verified toolchain finds one.
export type TestedToolchainStore = UnpackedArchiveStore<LockedTestedToolchain>;

// The proof kits of the toolchains, one whole Rattle tree prepared for a verified build per toolchain, keyed as the
// toolchain it belongs to. The integrity of the kit archive it was unpacked from stands in a record inside the tree,
// since the registry may build the kit of a toolchain again; a replace writes the record before the tree reaches its
// place.
export type ProofKitStore = ReplacingArchiveStore<LockedToolchain>;

export type ProofKitStoreReader = ReplacingArchiveStoreReader<LockedToolchain>;

export const TOOLCHAINS_FOLDER_NAME = 'toolchains';

export const TESTED_TOOLCHAINS_FOLDER_NAME = 'tested-toolchains';

export const PROOF_KITS_FOLDER_NAME = 'proof-kits';

// The rules of a kit archive refuse every entry under build/ but build/checked/, so no entry collides with the record.
export const PROOF_KIT_INTEGRITY_RECORD_PATH = 'build/proof-kit-integrity';

// The integrity names the folder in hex, because base64 holds `/` and differs by case, which a case-insensitive file
// system folds.
const toToolchainFolderPath = (key: LockedToolchain | LockedTestedToolchain): string =>
{
  return join(key.target, key.rattle, integrityToHexDigest(key.integrity));
};

export const toListedToolchain = (indexToolchain: IndexToolchain): LockedToolchain =>
{
  return { rattle: indexToolchain.rattle, target: indexToolchain.target, integrity: indexToolchain.integrity };
};

export const createToolchainStore = (rootFolderPath: string): ToolchainStore =>
{
  return createUnpackedArchiveStore<LockedToolchain>({
    rootFolderPath: rootFolderPath,
    rules: toolchainArchiveRules,
    toRelativeFolderPath: toToolchainFolderPath,
    loadFreeDiskBytes: loadFreeDiskBytes,
  });
};

export const createTestedToolchainStore = (rootFolderPath: string): TestedToolchainStore =>
{
  return createUnpackedArchiveStore<LockedTestedToolchain>({
    rootFolderPath: rootFolderPath,
    rules: testedToolchainArchiveRules,
    toRelativeFolderPath: toToolchainFolderPath,
    loadFreeDiskBytes: loadFreeDiskBytes,
  });
};

export const createProofKitStore = (
  rootFolderPath: string,
  loadFreeBytes: FreeDiskBytesLoader = loadFreeDiskBytes,
): ProofKitStore =>
{
  return createReplacingArchiveStore<LockedToolchain>({
    rootFolderPath: rootFolderPath,
    rules: proofKitArchiveRules,
    toRelativeFolderPath: toToolchainFolderPath,
    loadFreeDiskBytes: loadFreeBytes,
    integrityRecordRelativePath: PROOF_KIT_INTEGRITY_RECORD_PATH,
  });
};
