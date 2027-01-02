import type { ArtifactEntry, ArtifactKind } from '@rattlebell/contract/artifact-entry';
import type { HandedEntry } from '@rattlebell/contract/check-assignment';
import type { BellError, Result } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';
import type { ArtifactEntryPlan } from '@rattlebell/proof-system/artifact-entry-plan';
import type { BuiltCrate } from '@rattlebell/proof-system/proof-system';

import type { EntryLeftOutReason, TakenCrate } from './handed-artifacts.ts';

import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

import { gatherVerifiedFile, spoolVerifiedFile } from '@rattlebell/archive/served-file';
import { buildPackedArtifactFileName, parseArtifactEntry, sumSizeBytes } from '@rattlebell/contract/artifact-entry';
import { collectEachResult, collectEachResultConcurrently } from '@rattlebell/contract/errors';
import { ARTIFACT_ENTRY_MAX_BYTES } from '@rattlebell/contract/limits';
import { attemptSystemCall } from '@rattlebell/contract/system-call';
import { decodeUtf8Text } from '@rattlebell/contract/utf8-text';

import { loadSignedFile } from '../signed-file.ts';
import { selectTakenCrates } from './handed-artifacts.ts';

const ENTRY_LOAD_CONCURRENCY = 8;

// An entry as the assignment hands it over for one package.
export type PackageHandedEntry = {
  name: PackageName;
  // null where the run does not name the package.
  version: Version | null;
  handed: HandedEntry;
};

export type HandedEntryLoad = {
  entry: PackageHandedEntry;
  // Every crate the task takes of the package, or why it makes the package itself.
  outcome: Result<BuiltCrate[], EntryLeftOutReason>;
};

export const leaveAllOut = (entries: PackageHandedEntry[], reason: EntryLeftOutReason): HandedEntryLoad[] =>
{
  return entries.map((entry) => ({ entry: entry, outcome: { success: false, error: reason } }));
};

type EntriesLoad = {
  // Of the packages below the version under check alone, so no crate of that version is ever taken.
  plansBelow: ArtifactEntryPlan[];
  // As those of selectTakenCrates. No other file is loaded, and none takes room.
  neededKinds: ArtifactKind[];
  // Of root, and below no folder another user can write to.
  entriesFolderPath: string;
  // Ends with the signal.
  fetch: typeof fetch;
  // Aborts once the time of the load ran out.
  signal: AbortSignal;
};

// What the entries may take of the disk together, packed and unpacked.
type RoomLedger = {
  freeBytes: number;
};

const findFileLeftOutReason = (error: BellError, signal: AbortSignal): EntryLeftOutReason =>
{
  if (error.code === 'integrity-mismatch')
  {
    return 'hash-mismatch';
  }

  return signal.aborted ? 'out-of-time' : 'not-loaded';
};

const loadDocument = async (
  load: EntriesLoad,
  handed: HandedEntry,
): Promise<Result<ArtifactEntry, EntryLeftOutReason>> =>
{
  // parseArtifactEntry refuses a larger one, which then needs no download.
  if (handed.document.sizeBytes > ARTIFACT_ENTRY_MAX_BYTES)
  {
    return { success: false, error: 'unreadable' };
  }

  const fileText = 'the document of the entry';
  const stream = await loadSignedFile({ fetch: load.fetch, signedUrl: handed.document.url, fileText: fileText });
  const bytes = stream.success
    ? await gatherVerifiedFile({
      stream: stream.value,
      expectedIntegrity: handed.document.integrity,
      expectedSizeBytes: handed.document.sizeBytes,
      fileText: fileText,
    })
    : stream;

  if (!bytes.success)
  {
    return { success: false, error: findFileLeftOutReason(bytes.error, load.signal) };
  }

  const text = decodeUtf8Text(bytes.value);
  const document = text === null ? null : parseArtifactEntry(text);

  if (document === null || !document.success)
  {
    return { success: false, error: document?.error.kind === 'incomplete' ? 'incomplete' : 'unreadable' };
  }

  return document;
};

const buildCrateFolderPath = (load: EntriesLoad, crate: TakenCrate): string =>
{
  return join(load.entriesFolderPath, crate.name);
};

const spoolCrate = async (load: EntriesLoad, crate: TakenCrate): Promise<Result<null, EntryLeftOutReason>> =>
{
  const folderPath = buildCrateFolderPath(load, crate);
  const created = await attemptSystemCall(() => mkdir(folderPath));

  if (!created.success)
  {
    return { success: false, error: 'not-loaded' };
  }

  const spools = await collectEachResult(crate.artifacts, async ({ fileName, signedUrl, packed }) =>
  {
    const packedFileName = buildPackedArtifactFileName(fileName);
    const stream = await loadSignedFile({ fetch: load.fetch, signedUrl: signedUrl, fileText: packedFileName });

    return stream.success
      ? spoolVerifiedFile({
        stream: stream.value,
        filePath: join(folderPath, packedFileName),
        expectedIntegrity: packed.integrity,
        expectedSizeBytes: packed.sizeBytes,
        fileText: packedFileName,
      })
      : stream;
  });

  return spools.success
    ? { success: true, value: null }
    : { success: false, error: findFileLeftOutReason(spools.error, load.signal) };
};

// The packed files and what the task unpacks of them, which stand on the disk at the same time.
const sumCrateBytes = (crates: TakenCrate[]): number =>
{
  const artifacts = crates.flatMap((crate) => crate.artifacts);

  return sumSizeBytes(artifacts, 'packed') + sumSizeBytes(artifacts, 'plain');
};

const removeCrateFolders = async (load: EntriesLoad, crates: TakenCrate[]): Promise<boolean> =>
{
  const removed = await attemptSystemCall(async () =>
  {
    for (const crate of crates)
    {
      await rm(buildCrateFolderPath(load, crate), { recursive: true, force: true });
    }
  });

  return removed.success;
};

// Lays the files of the crates down, or none of them, and then gives the room back.
const spoolCrates = async (params: {
  load: EntriesLoad;
  room: RoomLedger;
  crates: TakenCrate[];
}): Promise<Result<null, EntryLeftOutReason>> =>
{
  const sizeBytes = sumCrateBytes(params.crates);

  if (sizeBytes > params.room.freeBytes)
  {
    return { success: false, error: 'no-room' };
  }

  params.room.freeBytes -= sizeBytes;

  const spools = await collectEachResult(params.crates, (crate) => spoolCrate(params.load, crate));

  if (spools.success)
  {
    return { success: true, value: null };
  }

  if (await removeCrateFolders(params.load, params.crates))
  {
    params.room.freeBytes += sizeBytes;
  }

  return spools;
};

const loadEntry = async (params: {
  load: EntriesLoad;
  room: RoomLedger;
  entry: PackageHandedEntry;
}): Promise<HandedEntryLoad['outcome']> =>
{
  const { handed, name } = params.entry;
  const plan = params.load.plansBelow.find((candidate) => candidate.inputs.name === name);

  // The key covers every input of an entry, so this one comparison holds them all against what the runner knows. It stands
  // before any download, so an entry of another key costs none.
  if (plan === undefined || handed.key !== plan.key)
  {
    return { success: false, error: 'other-key' };
  }

  if (params.load.signal.aborted)
  {
    return { success: false, error: 'out-of-time' };
  }

  const document = await loadDocument(params.load, handed);

  if (!document.success)
  {
    return document;
  }

  const crates = selectTakenCrates({
    handed: handed,
    plan: plan,
    document: document.value,
    neededKinds: params.load.neededKinds,
  });

  if (!crates.success)
  {
    return crates;
  }

  const spooled = await spoolCrates({ load: params.load, room: params.room, crates: crates.value });

  if (!spooled.success)
  {
    return spooled;
  }

  const builtCrates = crates.value.map((crate): BuiltCrate =>
  {
    return {
      name: crate.name,
      version: plan.inputs.version,
      folderPath: buildCrateFolderPath(params.load, crate),
      files: Object.fromEntries(crate.artifacts.map((artifact) => [artifact.fileName, artifact.plain])),
    };
  });

  return { success: true, value: builtCrates };
};

// Loads each entry on its own, so one that fails is left out and stops no other. Answers one load per entry, in their
// order.
export const loadHandedEntries = async (
  params: EntriesLoad & {
    entries: PackageHandedEntry[];
    roomBytes: number;
  },
): Promise<HandedEntryLoad[]> =>
{
  // mkdir refuses a path where something stands, a link of another user among it, and then nothing is written below it.
  const created = await attemptSystemCall(() => mkdir(params.entriesFolderPath));

  if (!created.success)
  {
    return leaveAllOut(params.entries, 'not-loaded');
  }

  const room: RoomLedger = { freeBytes: params.roomBytes };
  const loads = await collectEachResultConcurrently<PackageHandedEntry, HandedEntryLoad, never>({
    items: params.entries,
    concurrency: ENTRY_LOAD_CONCURRENCY,
    loadResult: async (entry) =>
    {
      const outcome = await loadEntry({ load: params, room: room, entry: entry });

      return { success: true, value: { entry: entry, outcome: outcome } };
    },
  });

  // loadResult always succeeds, so the error is of the type never and no run reaches it.
  return loads.success ? loads.value : loads.error;
};
