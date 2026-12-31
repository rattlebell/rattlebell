import type { ArtifactKind } from '@rattlebell/contract/artifact-entry';
import type { PlatformCheckTask } from '@rattlebell/contract/checks';
import type { Result } from '@rattlebell/contract/errors';
import type { CrateName } from '@rattlebell/contract/names';
import type { SizedIntegrity } from '@rattlebell/contract/versions';
import type { ArtifactEntryPlan } from '@rattlebell/proof-system/artifact-entry-plan';

import type { CheckObject } from '../platform-check-storage.ts';

import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { artifactKinds, buildArtifactFileName } from '@rattlebell/contract/artifact-entry';
import { specArtifactEntry, specArtifactEntryInputs } from '@rattlebell/contract/artifact-entry.fixtures';
import {
  buildPlatformCheckObjectKey,
  platformCheckCallerIdSchema,
  platformCheckResultFolderSchema,
} from '@rattlebell/contract/checks';
import { getMadeCratesFolderPath } from '@rattlebell/proof-system/cargo-rattle';
import { onTestFinished, vi } from 'vitest';

import { ownUid } from '../proved-program.fixtures.ts';
import { saveArtifactEntry } from './save-artifact-entry.ts';

const specTask: PlatformCheckTask = {
  resultFolder: platformCheckResultFolderSchema.parse('runs/2026-12-21'),
  callerId: platformCheckCallerIdSchema.parse('AROAEXAMPLEROLEID:4f1c2b7e'),
};

// Of acme__http with its internal crate codec.
export const specPlan: ArtifactEntryPlan = { inputs: specArtifactEntryInputs, key: specArtifactEntry.key };

export const buildSpecArtifactBytes = (crateName: CrateName, kind: ArtifactKind): Buffer =>
{
  return Buffer.from(`the ${kind} of ${crateName}\n`.repeat(100));
};

export const getSpecArtifactPath = (proofFolderPath: string, crateName: CrateName, kind: ArtifactKind): string =>
{
  return join(getMadeCratesFolderPath(proofFolderPath), crateName, buildArtifactFileName(crateName, kind));
};

// The folder of a proof that left every kind of file for each crate of the plan.
export const createSpecProofFolder = async (): Promise<string> =>
{
  const proofFolderPath = await createTemporaryFolder();

  for (const crate of specPlan.inputs.crates)
  {
    await mkdir(join(getMadeCratesFolderPath(proofFolderPath), crate.name), { recursive: true });

    for (const kind of artifactKinds)
    {
      await writeFile(
        getSpecArtifactPath(proofFolderPath, crate.name, kind),
        buildSpecArtifactBytes(crate.name, kind),
      );
    }
  }

  return proofFolderPath;
};

type SpecSavedObject = {
  // Below the folder of the check.
  path: string;
  contentType: string;
  body: CheckObject['body'];
  bytes: Buffer;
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
  const askedPaths: string[] = [];
  const objects: SpecSavedObject[] = [];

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
    storage: {
      saveObject: async ({ buildKey, body, contentType }, signal) =>
      {
        const path = buildKey(specTask).slice(buildPlatformCheckObjectKey(specTask, '').length);
        const refusal = signal?.aborted === true ? 'AbortError' : params.refuseSave?.(path) ?? null;

        askedPaths.push(path);

        if (refusal !== null)
        {
          return { success: false, error: refusal };
        }

        objects.push({
          path: path,
          contentType: contentType,
          body: body,
          bytes: body.kind === 'file' ? await readFile(body.filePath) : Buffer.from(body.bytes),
        });

        return { success: true, value: null };
      },
    },
    signal: params.signal ?? new AbortController().signal,
  });

  return {
    saved: saved,
    askedPaths: askedPaths,
    objects: objects,
    leftFileNames: await readdir(systemFolderPath),
  };
};
