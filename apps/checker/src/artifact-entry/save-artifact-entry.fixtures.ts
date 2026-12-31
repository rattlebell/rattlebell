import type { Result } from '@rattlebell/contract/errors';
import type { SizedIntegrity } from '@rattlebell/contract/versions';
import type { ArtifactEntryPlan } from '@rattlebell/proof-system/artifact-entry-plan';

import type { SpecSavedObject } from '../platform-check-storage.fixtures.ts';

import { readdir } from 'node:fs/promises';

import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { artifactKinds } from '@rattlebell/contract/artifact-entry';
import { specArtifactEntry, specArtifactEntryInputs } from '@rattlebell/contract/artifact-entry.fixtures';
import { onTestFinished, vi } from 'vitest';

import { createSpecObjectStorage } from '../platform-check-storage.fixtures.ts';
import { buildSpecArtifactTexts, saveSpecArtifacts } from '../proof-folder.fixtures.ts';
import { ownUid } from '../proved-program.fixtures.ts';
import { saveArtifactEntry } from './save-artifact-entry.ts';

// Of acme__http with its internal crate codec.
export const specPlan: ArtifactEntryPlan = { inputs: specArtifactEntryInputs, key: specArtifactEntry.key };

// The folder of a proof that left every kind of file for each crate of the plan.
export const createSpecProofFolder = async (): Promise<string> =>
{
  const proofFolderPath = await createTemporaryFolder();
  const crateNames = specPlan.inputs.crates.map((crate) => crate.name);

  await saveSpecArtifacts(proofFolderPath, buildSpecArtifactTexts(crateNames, artifactKinds));

  return proofFolderPath;
};

type SpecSaveEnd = {
  saved: Result<SizedIntegrity, string>;
  // Every one the storage was asked to save, a refused one included.
  askedPaths: string[];
  objects: SpecSavedObject[];
  // What still stands in the temporary folder of the system.
  leftFileNames: string[];
};

// Saves the entry of the plan against a storage that keeps what it is given.
export const saveSpecEntry = async (params: {
  // Changes what the proof left.
  leave?: (proofFolderPath: string) => Promise<unknown>;
  ownerUid?: number;
  // Answers why the storage does not take the object of a path; null for one it takes.
  refuseSave?: (path: string) => string | null;
  signal?: AbortSignal;
}): Promise<SpecSaveEnd> =>
{
  const proofFolderPath = await createSpecProofFolder();
  const systemFolderPath = await createTemporaryFolder();
  const storage = createSpecObjectStorage(params.refuseSave);

  await params.leave?.(proofFolderPath);
  vi.stubEnv('TMPDIR', systemFolderPath);
  onTestFinished(() =>
  {
    vi.unstubAllEnvs();
  });

  const saved = await saveArtifactEntry({
    plan: specPlan,
    proofFolderPath: proofFolderPath,
    ownerUid: params.ownerUid ?? ownUid,
    storage: storage,
    signal: params.signal ?? new AbortController().signal,
  });

  return {
    saved: saved,
    askedPaths: storage.askedPaths,
    objects: storage.savedObjects,
    leftFileNames: await readdir(systemFolderPath),
  };
};
