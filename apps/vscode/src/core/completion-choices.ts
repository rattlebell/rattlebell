import type { PackageName } from '@rattlebell/contract/names';
import type { PackageListing } from '@rattlebell/contract/routes/packages';
import type { Version } from '@rattlebell/contract/versions';

import type { EntryLookupAnswered, PackageLookup } from './lookup-plan.ts';
import type { ManifestCursorName, ManifestCursorRange, ManifestEntry } from './manifest-text.ts';

export type NameChoice = {
  name: PackageName;
  displayName: string;
  // One line of plain text.
  description: string;
};

export type RangeChoice = {
  version: Version;
  // What the value becomes, without its quotes.
  rangeText: string;
  // Why bell would not take the version, as one line of plain text; null for a candidate.
  refusalText: string | null;
};

// In the order of the listings.
export const listNameChoices = (params: {
  listings: PackageListing[];
  entries: ManifestEntry[];
  cursor: ManifestCursorName;
}): NameChoice[] =>
{
  throw new Error(`Not built yet: ${params.listings.length}`);
};

// The first is the best one.
export const listRangeChoices = (params: {
  cursor: ManifestCursorRange;
  lookup: PackageLookup;
  answer: EntryLookupAnswered;
  now: Date;
}): RangeChoice[] =>
{
  throw new Error(`Not built yet: ${params.lookup.name}`);
};
