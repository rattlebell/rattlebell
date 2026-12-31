import type { ArtifactEntry, ArtifactEntryFault } from '@rattlebell/contract/artifact-entry';
import type { Result } from '@rattlebell/contract/errors';
import type { SizedIntegrity } from '@rattlebell/contract/versions';
import type { ArtifactEntryPlan } from '@rattlebell/proof-system/artifact-entry-plan';

import type { PlatformCheckStorage } from '../platform-check-storage.ts';
import type { PackedArtifact } from './pack-artifacts.ts';

import { mkdtempDisposable } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { computeIntegrity } from '@rattlebell/archive/integrity';
import {
  ARTIFACT_ENTRY_FORMAT_VERSION,
  buildArtifactFileName,
  buildPlatformCheckArtifactEntryKey,
  buildPlatformCheckArtifactKey,
  parseArtifactEntry,
} from '@rattlebell/contract/artifact-entry';

import { packArtifacts } from './pack-artifacts.ts';

type SaveArtifactEntryParams = {
  plan: ArtifactEntryPlan;
  proofFolderPath: string;
  ownerUid: number;
  storage: Pick<PlatformCheckStorage, 'saveObject'>;
  // Aborts once the time of the entry ran out.
  signal: AbortSignal;
};

const formatEntryFault = (fault: ArtifactEntryFault): string =>
{
  switch (fault.kind)
  {
    case 'unknown':
      return 'it has a form this checker does not know';
    case 'incomplete':
      return `it lacks ${
        fault.missingArtifacts.map((artifact) => buildArtifactFileName(artifact.crateName, artifact.kind)).join(', ')
      }`;
    case 'malformed':
      return fault.message;
  }
};

const buildEntryText = (plan: ArtifactEntryPlan, packedArtifacts: PackedArtifact[]): Result<string, string> =>
{
  const entry: ArtifactEntry = {
    formatVersion: ARTIFACT_ENTRY_FORMAT_VERSION,
    kind: 'proof',
    key: plan.key,
    inputs: plan.inputs,
    artifacts: packedArtifacts.map((packed) => packed.artifact),
  };
  const text = JSON.stringify(entry);
  const parsed = parseArtifactEntry(text);

  return parsed.success
    ? { success: true, value: text }
    : { success: false, error: `the document of the entry is not valid: ${formatEntryFault(parsed.error)}` };
};

const savePackedArtifact = async (
  params: Pick<SaveArtifactEntryParams, 'storage' | 'signal'>,
  packed: PackedArtifact,
): Promise<string | null> =>
{
  const { crateName, kind } = packed.artifact;
  const saved = await params.storage.saveObject({
    buildKey: (task) => buildPlatformCheckArtifactKey({ ...task, crateName: crateName, kind: kind }),
    body: { kind: 'file', filePath: packed.filePath, ...packed.artifact.packed },
    contentType: 'application/zstd',
  }, params.signal);

  return saved.success ? null : `${buildArtifactFileName(crateName, kind)} could not be saved: ${saved.error}`;
};

const packAndSaveEntry = async (params: SaveArtifactEntryParams): Promise<Result<SizedIntegrity, string>> =>
{
  // Its mode is 0700, so no other user enters it.
  await using packedFolder = await mkdtempDisposable(join(tmpdir(), 'rattlebell-artifacts-'));
  const packedArtifacts = await packArtifacts({
    plan: params.plan,
    proofFolderPath: params.proofFolderPath,
    ownerUid: params.ownerUid,
    packedFolderPath: packedFolder.path,
    signal: params.signal,
  });

  if (!packedArtifacts.success)
  {
    return packedArtifacts;
  }

  const entryText = buildEntryText(params.plan, packedArtifacts.value);

  if (!entryText.success)
  {
    return entryText;
  }

  for (const packed of packedArtifacts.value)
  {
    const fault = await savePackedArtifact(params, packed);

    if (fault !== null)
    {
      return { success: false, error: fault };
    }
  }

  const entryBytes = Buffer.from(entryText.value);
  const saved = await params.storage.saveObject({
    buildKey: buildPlatformCheckArtifactEntryKey,
    body: { kind: 'bytes', bytes: entryBytes },
    contentType: 'application/json',
  }, params.signal);

  return saved.success
    ? { success: true, value: { integrity: computeIntegrity(entryBytes), sizeBytes: entryBytes.byteLength } }
    : { success: false, error: `the document of the entry could not be saved: ${saved.error}` };
};

// Saves the files the proof built for the package of a plan, then the document of their entry. Answers the name of the
// entry, or why there is none. Throws an error of the system for the folder of the packed files alone.
export const saveArtifactEntry = async (params: SaveArtifactEntryParams): Promise<Result<SizedIntegrity, string>> =>
{
  const saved = await packAndSaveEntry(params);

  // What the abort of the signal ended fails with a cause that does not say so.
  return saved.success || !params.signal.aborted
    ? saved
    : { success: false, error: `the time of the entry ran out: ${saved.error}` };
};
