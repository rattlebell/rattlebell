import type { LockedToolchain } from '@rattlebell/contract/lockfile';

import type { ProofKitStore } from '../lib/toolchain-store.ts';

import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { writeFolderFiles } from '@rattlebell/archive/archive.fixtures';

import { createProofKitStore, PROOF_KIT_INTEGRITY_RECORD_PATH } from '../lib/toolchain-store.ts';
import { RATTLE_TREE_VERIFIED_BUILD_PATHS } from '../toolchain/rattle-tree.ts';
import { createTemporaryFolder } from './temporary-folder.ts';

// The version the .bazelversion of a spec Rattle tree names.
export const SPEC_BAZEL_VERSION = '9.3.1';

// A Rattle tree in folderPath, created as needed, that holds every path a verified build reads.
export const createSpecRattleTree = async (folderPath: string): Promise<void> =>
{
  for (const treePath of RATTLE_TREE_VERIFIED_BUILD_PATHS)
  {
    const absolutePath = join(folderPath, treePath.path);

    if (treePath.kind === 'folder')
    {
      await mkdir(absolutePath, { recursive: true });

      continue;
    }

    await mkdir(dirname(absolutePath), { recursive: true });
    await writeFile(absolutePath, treePath.path === '.bazelversion' ? `${SPEC_BAZEL_VERSION}\n` : '');

    if (treePath.kind === 'executable-file')
    {
      await chmod(absolutePath, 0o755);
    }
  }
};

export type SpecProofKit = {
  proofKits: ProofKitStore;
  // Names the archive the proof kit was installed from.
  integrityRecordPath: string;
};

// A store of its own that holds the proof kit of the toolchain, installed from an archive of the integrity.
export const createSpecProofKit = async (toolchain: LockedToolchain, integrity: string): Promise<SpecProofKit> =>
{
  const proofKits = createProofKitStore(await createTemporaryFolder());
  const treeFolderPath = proofKits.getFolderPath(toolchain);
  const integrityRecordPath = join(treeFolderPath, PROOF_KIT_INTEGRITY_RECORD_PATH);

  await createSpecRattleTree(treeFolderPath);
  await writeFolderFiles(treeFolderPath, { [PROOF_KIT_INTEGRITY_RECORD_PATH]: `${integrity}\n` });

  return { proofKits: proofKits, integrityRecordPath: integrityRecordPath };
};
