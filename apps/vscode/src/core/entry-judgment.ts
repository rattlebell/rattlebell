import type { CompilerIdentity } from '@rattlebell/contract/compilers';
import type { PackageDocument, PackageVersion, VersionDeprecation } from '@rattlebell/contract/package-document';
import type { Range, Version } from '@rattlebell/contract/versions';
import type { RangeJudgment } from '@rattlebell/resolver/range-judgment';
import type {
  CandidateRefusal,
  HeldBackVersions,
  VersionRefusalNotAccepted,
} from '@rattlebell/resolver/version-refusals';

import {
  findCountingCheck,
  findNewestResolvableVersion,
  findPublishedDeprecation,
} from '@rattlebell/contract/package-document';
import {
  anyVersionRange,
  buildCaretRange,
  buildExactRange,
  compareVersions,
  findNewestVersion,
} from '@rattlebell/contract/versions';
import { judgeRange } from '@rattlebell/resolver/range-judgment';
import {
  buildCandidateContext,
  findCandidateRefusal,
  findPlatformRefusal,
  listPublishedVersions,
} from '@rattlebell/resolver/version-refusals';

import type {
  EntryJudgmentOverridden,
  EntryJudgmentUnjudged,
  EntryObstacle,
  EntryPlanLookup,
  LookupAnswer,
  LookupFailure,
} from './lookup-plan.ts';
import type { ManifestEntry } from './manifest-text.ts';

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
  isDeprecated: boolean;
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
  // The best one that is not deprecated.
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
  // What the quick fix writes; null where there is nothing better to take, or where bell would take a deprecated version
  // for it.
  newRange: Range | null;
};

export type EntryJudgment =
  | EntryJudgmentJudged
  | EntryJudgmentOverridden
  | EntryJudgmentUnjudged<EntryObstacle | LookupFailure>;

export type JudgedEntry = {
  entry: ManifestEntry;
  judgment: EntryJudgment;
};

const describeVersion = (version: PackageVersion, compiler: CompilerIdentity | null): DescribedVersion =>
{
  const refusal = findPlatformRefusal(version, compiler);

  if (refusal !== null)
  {
    return { version: version, platformCheck: { kind: 'refused', refusal: refusal } };
  }

  const check = findCountingCheck(version, compiler);

  if (check === null)
  {
    throw new Error(`The platform accepted ${version.version}, and no check of it counts.`);
  }

  return { version: version, platformCheck: { kind: 'proved', compiler: check.compiler } };
};

const getTakenVersion = (rangeJudgment: RangeJudgment): PackageVersion | null =>
{
  return rangeJudgment.kind === 'taken' ? rangeJudgment.version : null;
};

const listEntryMarks = (rangeJudgment: RangeJudgment, newer: Version | null): EntryMark[] =>
{
  switch (rangeJudgment.kind)
  {
    case 'unsatisfied':
      return [{ kind: 'takes-nothing', heldBack: null }];
    case 'held-back':
      // Waiting is enough for a version that only has to come of age.
      return rangeJudgment.heldBack.kind === 'too-young'
        ? []
        : [{ kind: 'takes-nothing', heldBack: rangeJudgment.heldBack }];
    case 'taken':
    {
      const { version } = rangeJudgment;
      const deprecation = findPublishedDeprecation(version);
      const marks: EntryMark[] = [];

      if (deprecation !== null)
      {
        marks.push({ kind: 'deprecated', version: version.version, deprecation: deprecation });
      }

      if (newer !== null)
      {
        marks.push({ kind: 'newer', version: newer });
      }

      return marks;
    }
  }
};

const isDeprecated = (version: PackageVersion): boolean =>
{
  return findPublishedDeprecation(version) !== null;
};

export const judgeEntry = (params: {
  plan: EntryPlanLookup;
  answer: LookupAnswer;
  now: Date;
}): EntryJudgment =>
{
  if (params.answer.kind !== 'found')
  {
    return { kind: 'unjudged', reason: params.answer };
  }

  const context = buildCandidateContext({
    root: params.plan.lookup.rules.root,
    compiler: params.answer.compiler,
    now: params.now,
  });
  const judge = (document: PackageDocument, range: Range): RangeJudgment =>
  {
    return judgeRange({ context: context, name: params.plan.lookup.name, document: document, range: range });
  };
  const maintainedDocument: PackageDocument = {
    ...params.answer.document,
    versions: params.answer.document.versions.filter((version) => !isDeprecated(version)),
  };
  const rangeJudgment = judge(params.answer.document, params.plan.range);
  const taken = getTakenVersion(rangeJudgment);
  const best = getTakenVersion(judge(maintainedDocument, anyVersionRange));
  const isBestNewer = best !== null && (taken === null || compareVersions(best.version, taken.version) > 0);
  const newVersion = isBestNewer ? best.version : null;
  // The quick fix writes what `bell add` writes for the version in this list, whatever operator the old range has.
  const buildNewRange = params.plan.list === 'failedProofDependencies' ? buildExactRange : buildCaretRange;
  const newRange = newVersion === null ? null : buildNewRange(newVersion);
  const takenByNewRange = newRange === null ? null : getTakenVersion(judge(params.answer.document, newRange));
  const isNewRangeBetter = takenByNewRange !== null && !isDeprecated(takenByNewRange);
  const described = taken ?? findNewestVersion(listPublishedVersions(params.answer.document));
  const newest = findNewestResolvableVersion(params.answer.document.versions);
  const marks = listEntryMarks(rangeJudgment, newVersion);

  return {
    kind: 'judged',
    rangeJudgment: rangeJudgment,
    described: described === null ? null : describeVersion(described, params.answer.compiler),
    newest: newest === null ? null : {
      version: newest.version,
      isDeprecated: isDeprecated(newest),
      refusal: findCandidateRefusal({ context: context, name: params.plan.lookup.name, version: newest }),
    },
    marks: marks,
    // An entry without a mark needs no fix: a range that waits for a release age would get an older version.
    newRange: isNewRangeBetter && marks.length > 0 ? newRange : null,
  };
};
