import type { Readable } from 'node:stream';

import { join } from 'node:path';

import type { BellResult } from '@rattlebell/contract/errors';
import type { LockedToolchain } from '@rattlebell/contract/lockfile';
import type { Integrity } from '@rattlebell/contract/versions';

import { toolchainArchiveRules } from '@rattlebell/archive/toolchain-rules';
import { integrityToHexDigest } from '@rattlebell/contract/versions';

import type { StoreFolders, UnpackedArchiveStore } from './unpacked-archive-store.ts';

import { createStoreFolders, createUnpackedArchiveStore } from './unpacked-archive-store.ts';

// The global store of unpacked Rattle toolchains, one folder per target, commit, and archive integrity; each folder
// is a RATTLE_HOME. Nothing is written inside the folder.
export type ToolchainStore = UnpackedArchiveStore<LockedToolchain>;

// The proof kits of the toolchains, one whole Rattle tree prepared for a verified build per toolchain, keyed as the
// toolchain it belongs to. The integrity of the kit archive it was unpacked from stands in a record inside the tree,
// since the registry may build the kit of a toolchain again.
export type ProofKitStore = StoreFolders<LockedToolchain> & {
  // null when no kit stands at the place of the key, or its record holds no integrity.
  loadIntegrity: (key: LockedToolchain) => Promise<Integrity | null>;
  // Unpacks the kit archive after its integrity holds, runs prepareTree on the unpacked tree, records the integrity in
  // it, and puts it at the place of the key in one step, replacing the kit that stands there; a failure leaves the kit
  // that stood. Consumes the archive stream whatever it answers.
  replace: (params: {
    key: LockedToolchain;
    archive: Readable;
    expectedIntegrity: Integrity;
    expectedSizeBytes: number;
    prepareTree: (treeFolderPath: string) => Promise<BellResult<null>>;
    // Called once the archive is downloaded and its integrity holds, before its entries are read.
    reportUnpacking: () => void;
  }) => Promise<BellResult<{ folderPath: string; }>>;
};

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

export const createProofKitStore = (rootFolderPath: string): ProofKitStore =>
{
  const folders = createStoreFolders<LockedToolchain>({
    rootFolderPath: rootFolderPath,
    toRelativeFolderPath: toToolchainFolderPath,
  });

  return {
    ...folders,
    loadIntegrity: () =>
    {
      throw new Error('The integrity record of a proof kit is not built yet.');
    },
    replace: () =>
    {
      throw new Error('The replace of a proof kit is not built yet.');
    },
  };
};
