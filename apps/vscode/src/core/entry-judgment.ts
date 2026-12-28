import type { CompilerIdentity } from '@rattlebell/contract/compilers';
import type { PackageVersion, VersionDeprecation } from '@rattlebell/contract/package-document';
import type { Range, Version } from '@rattlebell/contract/versions';
import type { RangeJudgment } from '@rattlebell/resolver/range-judgment';
import type {
  CandidateContext,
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
  findCandidateRefusal,
  findPlatformRefusal,
  listPublishedVersions,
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

// The manifest alone decides: no lockfile counts, and a version that is too young is left out.
export const buildManifestContext = (params: Pick<CandidateContext, 'root' | 'compiler' | 'now'>): CandidateContext =>
{
  return { ...params, young: { kind: 'wait' }, ageMetVersions: {}, locked: null };
};

export const judgeEntry = (plan: EntryPlanLookup, lookup: EntryLookup, now: Date): EntryJudgment =>
{
  if (lookup.kind !== 'answered')
  {
    return { kind: 'unjudged', reason: lookup };
  }

  const { document, compiler } = lookup;
  const { name, rules } = plan.lookup;
  const context = buildManifestContext({ root: rules.root, compiler: compiler, now: now });
  const rangeJudgment = judgeRange({ context: context, name: name, document: document, range: plan.range });
  const bestJudgment = judgeRange({ context: context, name: name, document: document, range: anyVersionRange });
  const taken = rangeJudgment.kind === 'taken' ? rangeJudgment.version : null;
  const best = bestJudgment.kind === 'taken' ? bestJudgment.version : null;
  const isBestNewer = best !== null
    && findPublishedDeprecation(best) === null
    && (taken === null || compareVersions(best.version, taken.version) > 0);
  const newVersion = isBestNewer ? best.version : null;
  const buildNewRange = plan.list === 'failedProofDependencies' ? buildExactRange : buildCaretRange;
  const described = taken ?? findNewestVersion(listPublishedVersions(document));
  const newest = findNewestResolvableVersion(document.versions);
  const marks = listEntryMarks(rangeJudgment, newVersion);

  return {
    kind: 'judged',
    rangeJudgment: rangeJudgment,
    described: described === null ? null : describeVersion(described, compiler),
    newest: newest === null ? null : {
      version: newest.version,
      refusal: findCandidateRefusal({ context: context, name: name, version: newest }),
    },
    marks: marks,
    // An entry without a mark needs no fix: a range that waits for a release age would get an older version.
    newRange: newVersion === null || marks.length === 0 ? null : buildNewRange(newVersion),
  };
};
