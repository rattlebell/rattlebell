import type { Artifact, ArtifactEntry, ArtifactKind } from '@rattlebell/contract/artifact-entry';
import type { HandedEntry } from '@rattlebell/contract/check-assignment';
import type { Result } from '@rattlebell/contract/errors';
import type { CrateName } from '@rattlebell/contract/names';
import type { ArtifactEntryPlan } from '@rattlebell/proof-system/artifact-entry-plan';

import { buildArtifactFileName } from '@rattlebell/contract/artifact-entry';
import { findOwnEntry } from '@rattlebell/contract/names';
import { computeArtifactEntryKey } from '@rattlebell/proof-system/artifact-entry-key';
import { listReachedCrateNames } from '@rattlebell/proof-system/crate/graph';

// What a task takes of the artifact entries it is handed. The plan is what the runner knows itself; the handed entry and
// its document only ever agree with it or not.

// As the log says it, without an address and without a text of the entry.
export const entryLeftOutTexts = {
  // Of every entry of a run.
  'tool-takes-none': 'the proof tool of the toolchain takes no built crate',
  'no-crate-list': 'the check has no list of its crates to compare the entry with',
  // Of one entry.
  'other-key': 'the entry was made from other inputs than the package has in this check',
  'not-loaded': 'a file of the entry could not be loaded',
  'hash-mismatch': 'a file of the entry has another hash or size than its own',
  'unreadable': 'the document of the entry is none this checker reads',
  'incomplete': 'the entry lacks a file the proof needs',
  'no-room': 'the files of the entry find no room on the disk',
  'out-of-time': 'the time to load the entries ran out',
} satisfies Record<string, string>;

export type EntryLeftOutReason = keyof typeof entryLeftOutTexts;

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

// Each crate the task takes of a planned entry, with every file it needs of it, or why it takes none. Every name comes
// from the plan, and the document only says the hashes and the sizes.
export const selectTakenCrates = (params: {
  handed: HandedEntry;
  plan: ArtifactEntryPlan;
  document: ArtifactEntry;
  // Of each crate. An entry that lacks one of them is left out whole.
  neededKinds: ArtifactKind[];
}): Result<TakenCrate[], EntryLeftOutReason> =>
{
  if (!isDocumentPlanned(params.document, params.plan))
  {
    return { success: false, error: 'other-key' };
  }

  const crates: TakenCrate[] = [];

  for (const crateName of listReachedCrateNames<CrateName>(params.plan.inputs.crates, params.plan.inputs.name))
  {
    const artifacts: TakenArtifact[] = [];

    for (const kind of params.neededKinds)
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
