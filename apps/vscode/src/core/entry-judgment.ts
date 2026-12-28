import type { CompilerIdentity } from '@rattlebell/contract/compilers';
import type { PackageVersion, VersionDeprecation } from '@rattlebell/contract/package-document';
import type { Range, Version } from '@rattlebell/contract/versions';
import type { RangeJudgment } from '@rattlebell/resolver/range-judgment';
import type {
  CandidateRefusal,
  HeldBackVersions,
  VersionRefusalNotAccepted,
} from '@rattlebell/resolver/version-refusals';

import type {
  EntryJudgmentOverridden,
  EntryJudgmentUnjudged,
  EntryLookup,
  EntryObstacle,
  EntryPlanLookup,
  LookupFailure,
} from './lookup-plan.ts';

type PlatformCheckProved = {
  kind: 'proved';
  // Of the check that counts.
  compiler: CompilerIdentity;
};

type PlatformCheckRefused = {
  kind: 'refused';
  refusal: VersionRefusalNotAccepted;
};

export type PlatformCheck = PlatformCheckProved | PlatformCheckRefused;

// The version whose description and platform check a reader sees.
export type DescribedVersion = {
  version: PackageVersion;
  platformCheck: PlatformCheck;
};

export type NewestVersion = {
  version: Version;
  // Why bell would not take it; null where it would.
  refusal: CandidateRefusal | null;
};

type EntryMarkTakesNothing = {
  kind: 'takes-nothing';
  // null where no published version satisfies the range.
  heldBack: HeldBackVersions | null;
};

type EntryMarkDeprecated = {
  kind: 'deprecated';
  version: Version;
  deprecation: VersionDeprecation;
};

type EntryMarkNewer = {
  kind: 'newer';
  version: Version;
};

export type EntryMark = EntryMarkTakesNothing | EntryMarkDeprecated | EntryMarkNewer;

export type EntryJudgmentJudged = {
  kind: 'judged';
  rangeJudgment: RangeJudgment;
  // The version the range takes, else the newest published one, yanked or not; null for a package without one.
  described: DescribedVersion | null;
  // null where every published version is yanked.
  newest: NewestVersion | null;
  marks: EntryMark[];
  // What the quick fix writes; null where there is nothing better to take.
  newRange: Range | null;
};

export type EntryJudgment =
  | EntryJudgmentJudged
  | EntryJudgmentOverridden
  | EntryJudgmentUnjudged<EntryObstacle | LookupFailure>;

export const judgeEntry = (plan: EntryPlanLookup, lookup: EntryLookup, now: Date): EntryJudgment =>
{
  throw new Error(`Not built yet: ${plan.lookup.name} ${lookup.kind} ${now.toISOString()}`);
};
