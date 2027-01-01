import type { Artifact, ArtifactEntry } from '@rattlebell/contract/artifact-entry';
import type { HandedEntry } from '@rattlebell/contract/check-assignment';
import type { Result } from '@rattlebell/contract/errors';
import type { CrateName } from '@rattlebell/contract/names';
import type { ArtifactEntryPlan } from '@rattlebell/proof-system/artifact-entry-plan';

import { buildArtifactFileName, requiredArtifactKinds } from '@rattlebell/contract/artifact-entry';
import { findOwnEntry } from '@rattlebell/contract/names';
import { computeArtifactEntryKey } from '@rattlebell/proof-system/artifact-entry-key';

// What a check takes of the artifact entries it is handed. The plan is what the runner knows itself; the handed entry and
// its document only ever agree with it or not.

export type EntryLeftOutReason =
  // Of every entry of a run.
  | 'tool-takes-none'
  | 'no-crate-list'
  // Of one entry.
  | 'other-key'
  | 'not-loaded'
  | 'hash-mismatch'
  | 'unreadable'
  | 'incomplete'
  | 'no-room'
  | 'out-of-time';

// As the log says it, without an address and without a text of the entry.
export const entryLeftOutTexts: Record<EntryLeftOutReason, string> = {
  'tool-takes-none': 'the proof tool of the toolchain takes no built crate',
  'no-crate-list': 'the check has no list of its crates to compare the entry with',
  'other-key': 'the entry was made from other inputs than the package has in this check',
  'not-loaded': 'a file of the entry could not be loaded',
  'hash-mismatch': 'a file of the entry has another hash or size than its own',
  'unreadable': 'the document of the entry is none this checker reads',
  'incomplete': 'the entry lacks a file the proof needs',
  'no-room': 'the files of the entry find no room on the disk',
  'out-of-time': 'the time to load the entries ran out',
};

// The key covers every input of an entry, so this one comparison holds them all against what the runner knows.
export const isHandedEntryPlanned = (handed: HandedEntry, plan: ArtifactEntryPlan): boolean =>
{
  return handed.key === plan.key;
};

export type TakenArtifact = Pick<Artifact, 'plain' | 'packed'> & {
  // Unpacked, by buildArtifactFileName.
  fileName: string;
  signedUrl: string;
};

export type TakenCrate = {
  name: CrateName;
  artifacts: TakenArtifact[];
};

const isDocumentPlanned = (document: ArtifactEntry, plan: ArtifactEntryPlan): boolean =>
{
  const computedKey = computeArtifactEntryKey(document.kind, document.inputs);

  return document.key === plan.key && computedKey.success && computedKey.value === plan.key;
};

// The main crate of the package and each internal one it reaches. The project of a check has no other one of a package
// below the version. buildCrateClosures needs each crate after those it uses, and no key holds a list to that order.
const listReachedCrateNames = ({ inputs }: ArtifactEntryPlan): CrateName[] =>
{
  const reachedNames = new Set<CrateName>([inputs.name]);

  // The loop visits each name added on the way too.
  for (const name of reachedNames)
  {
    for (const usedName of inputs.crates.find((crate) => crate.name === name)?.dependencyNames ?? [])
    {
      reachedNames.add(usedName);
    }
  }

  return inputs.crates.map((crate) => crate.name).filter((name) => reachedNames.has(name));
};

// Each crate the proof takes of a planned entry, with every file it needs of it, or why it takes none. Every name comes
// from the plan, and the document only says the hashes and the sizes.
export const selectTakenCrates = (params: {
  handed: HandedEntry;
  plan: ArtifactEntryPlan;
  document: ArtifactEntry;
}): Result<TakenCrate[], EntryLeftOutReason> =>
{
  if (!isDocumentPlanned(params.document, params.plan))
  {
    return { success: false, error: 'other-key' };
  }

  const crates: TakenCrate[] = [];

  for (const crateName of listReachedCrateNames(params.plan))
  {
    const artifacts: TakenArtifact[] = [];

    for (const kind of requiredArtifactKinds.proof)
    {
      const fileName = buildArtifactFileName(crateName, kind);
      const signedUrl = findOwnEntry(params.handed.artifactUrls, fileName);
      const artifact = params.document.artifacts.find((entry) => entry.crateName === crateName && entry.kind === kind);

      if (signedUrl === null || artifact === undefined)
      {
        return { success: false, error: 'incomplete' };
      }

      artifacts.push({ fileName: fileName, signedUrl: signedUrl, plain: artifact.plain, packed: artifact.packed });
    }

    crates.push({ name: crateName, artifacts: artifacts });
  }

  return { success: true, value: crates };
};
