import type { CompilerIdentity, CompilerPin } from '@rattlebell/contract/compilers';
import type { BellError } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { PackageDocument } from '@rattlebell/contract/package-document';
import type { PackageSearchText } from '@rattlebell/contract/package-search';
import type { Range } from '@rattlebell/contract/versions';

import { getEffectiveRange } from '@rattlebell/contract/manifest';
import { packageSearchTextSchema } from '@rattlebell/contract/package-search';

import type {
  ManifestCursorName,
  ManifestCursorRange,
  ManifestEntry,
  ManifestListName,
  ManifestReading,
  ManifestRulesReadable,
  ManifestRulesUnreadable,
} from './manifest-text.ts';

// What one question for a package document needs. Only the name is sent.
export type PackageLookup = {
  name: PackageName;
  rules: ManifestRulesReadable;
};

type LookupFailureOff = {
  kind: 'lookups-off';
};

type LookupFailureRegistry = {
  kind: 'registry-failed';
  error: BellError;
};

type LookupFailureCompiler = {
  kind: 'compiler-not-listed';
  pin: CompilerPin;
};

export type LookupFailure = LookupFailureOff | LookupFailureRegistry | LookupFailureCompiler;

export type EntryLookupAnswered = {
  kind: 'answered';
  document: PackageDocument;
  // The one the pin names; null for a file without a pin.
  compiler: CompilerIdentity | null;
};

// What the registry said to a PackageLookup.
export type EntryLookup = EntryLookupAnswered | LookupFailure;

// An entry of a dependency list whose range an override replaces.
export type EntryJudgmentOverridden = {
  kind: 'overridden';
  // Of the override.
  range: Range;
};

type EntryObstaclePath = {
  kind: 'path';
};

type EntryObstacleValue = {
  kind: 'unreadable-value';
};

type EntryObstacleOverride = {
  kind: 'unreadable-override';
};

type EntryObstacleRules = {
  kind: 'unreadable-rules';
  key: ManifestRulesUnreadable['key'];
};

// Why the file itself leaves an entry without a judgment.
export type EntryObstacle = EntryObstaclePath | EntryObstacleValue | EntryObstacleOverride | EntryObstacleRules;

export type EntryJudgmentUnjudged<TReason> = {
  kind: 'unjudged';
  reason: TReason;
};

export type EntryPlanSettled = {
  kind: 'settled';
  judgment: EntryJudgmentOverridden | EntryJudgmentUnjudged<EntryObstacle>;
};

export type EntryPlanLookup = {
  kind: 'lookup';
  lookup: PackageLookup;
  list: ManifestListName;
  range: Range;
};

export type EntryPlan = EntryPlanSettled | EntryPlanLookup;

const buildUnjudgedPlan = (obstacle: EntryObstacle): EntryPlanSettled =>
{
  return { kind: 'settled', judgment: { kind: 'unjudged', reason: obstacle } };
};

export const planEntry = (reading: ManifestReading, entry: ManifestEntry): EntryPlan =>
{
  if (reading.rules.kind === 'unreadable')
  {
    return buildUnjudgedPlan({ kind: 'unreadable-rules', key: reading.rules.key });
  }

  switch (entry.value.kind)
  {
    case 'path':
      return buildUnjudgedPlan({ kind: 'path' });
    case 'unreadable':
      return buildUnjudgedPlan({ kind: 'unreadable-value' });
    case 'range':
      break;
  }

  if (entry.list !== 'overrides')
  {
    const isOverrideUnreadable = reading.entries.some((other) =>
    {
      return other.list === 'overrides' && other.name === entry.name && other.value.kind === 'unreadable';
    });

    if (isOverrideUnreadable)
    {
      return buildUnjudgedPlan({ kind: 'unreadable-override' });
    }

    const effective = getEffectiveRange({
      overrides: reading.rules.root.overrides,
      name: entry.name,
      declaredRange: entry.value.range,
    });

    if (effective.overriddenRange !== null)
    {
      return { kind: 'settled', judgment: { kind: 'overridden', range: effective.range } };
    }
  }

  return {
    kind: 'lookup',
    lookup: { name: entry.name, rules: reading.rules },
    list: entry.list,
    range: entry.value.range,
  };
};

// null while the rules do not read, since they decide which versions are offered.
export const planRangeCompletion = (reading: ManifestReading, cursor: ManifestCursorRange): PackageLookup | null =>
{
  return reading.rules.kind === 'unreadable' ? null : { name: cursor.name, rules: reading.rules };
};

// null for a text the registry cannot search.
export const planNameSearch = (cursor: ManifestCursorName): PackageSearchText | null =>
{
  return packageSearchTextSchema.safeParse(cursor.typedText).data ?? null;
};
