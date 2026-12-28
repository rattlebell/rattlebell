import type { CompilerPin } from '@rattlebell/contract/compilers';
import type { DependencyListName } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { Range } from '@rattlebell/contract/versions';
import type { SearchRoot } from '@rattlebell/resolver/version-refusals';

// Offsets into the text of the file; the quotes of a JSON string belong to it, and end is the offset behind it.
export type TextSpan = {
  start: number;
  end: number;
};

export type ManifestListName = DependencyListName | 'overrides';

type ManifestEntryValueRange = {
  kind: 'range';
  // In failedProofDependencies the range of the one version the entry names.
  range: Range;
};

type ManifestEntryValuePath = {
  kind: 'path';
};

// Such as a range that is half typed.
type ManifestEntryValueUnreadable = {
  kind: 'unreadable';
};

export type ManifestEntryValue = ManifestEntryValueRange | ManifestEntryValuePath | ManifestEntryValueUnreadable;

export type ManifestEntry = {
  list: ManifestListName;
  name: PackageName;
  keySpan: TextSpan;
  valueSpan: TextSpan;
  value: ManifestEntryValue;
};

export type ManifestRulesReadable = {
  kind: 'readable';
  // Of the entries that read alone.
  root: SearchRoot;
  // null for a file without one.
  pin: CompilerPin | null;
};

export type ManifestRulesUnreadable = {
  kind: 'unreadable';
  key: 'rattle' | 'minimumReleaseAgeHours' | 'minimumReleaseAgeExclude';
};

export type ManifestReading = {
  // In the order of the file, without an entry whose name does not read.
  entries: ManifestEntry[];
  // What every entry is judged by.
  rules: ManifestRulesReadable | ManifestRulesUnreadable;
};

export type ManifestCursorName = {
  kind: 'name';
  list: ManifestListName;
  // Up to the cursor, without the quote.
  typedText: string;
  // Empty where no string stands yet.
  span: TextSpan;
  // Whether the entry has a value already, so a completion replaces its key alone.
  hasValue: boolean;
};

export type ManifestCursorRange = {
  kind: 'range';
  list: ManifestListName;
  name: PackageName;
  typedText: string;
  span: TextSpan;
};

export type ManifestCursor = ManifestCursorName | ManifestCursorRange;

export const readManifestText = (text: string): ManifestReading =>
{
  throw new Error(`Not built yet: ${text.length}`);
};

// null where no name and no range of a list stands.
export const findManifestCursor = (text: string, offset: number): ManifestCursor | null =>
{
  throw new Error(`Not built yet: ${text.length} ${offset}`);
};
