import type { CompilerIdentity } from '@rattlebell/contract/compilers';
import type { PackageName } from '@rattlebell/contract/names';
import type { PackageDocument, PackageVersion, VersionCheckJudgment } from '@rattlebell/contract/package-document';
import type { Range, Version } from '@rattlebell/contract/versions';

import { getVersionCheckJudgment } from '@rattlebell/contract/package-document';
import { compareVersions, isVersionSatisfying, sortVersionsNewestFirst } from '@rattlebell/contract/versions';

import type {
  CandidateContext,
  CandidateRefusal,
  HeldBackVersions,
  RefusedVersion,
  VersionRefusalTooYoung,
} from './version-refusals.ts';

import { formatShortList } from './format-limited-list.ts';
import {
  findCandidateRefusal,
  formatRefusedVersion,
  formatYankedVersions,
  judgeHeldBackVersions,
  listPublishedVersions,
} from './version-refusals.ts';

// No published version satisfies the range.
type RangeJudgmentUnsatisfied = {
  kind: 'unsatisfied';
};

// Published versions satisfy the range, and none of them is a candidate.
type RangeJudgmentHeldBack = {
  kind: 'held-back';
  heldBack: HeldBackVersions;
};

type RangeJudgmentTaken = {
  kind: 'taken';
  version: PackageVersion;
};

export type RangeJudgment = RangeJudgmentUnsatisfied | RangeJudgmentHeldBack | RangeJudgmentTaken;

// Accepted first, then accepted with another compiler, then every state that says nothing about the proof, then refused,
// which only an entry of failedProofDependencies lets in. uncheckable shares the rank of no answer, so the newest version
// of a package the platform cannot check does not yield to an old one nobody had checked.
const platformTierRanks = {
  'accepted': 0,
  'accepted-elsewhere': 1,
  'pending': 2,
  'undecided': 2,
  'not-checked': 2,
  'uncheckable': 2,
  'refused': 3,
} as const satisfies Record<VersionCheckJudgment['state'], number>;

export const getPlatformTierRank = (version: PackageVersion, compiler: CompilerIdentity | null): number =>
{
  return platformTierRanks[getVersionCheckJudgment(version, compiler).state];
};

// The locked version a command keeps first, then newest first, a yanked candidate last: only its lock makes it one, and
// a released lock yields to every version that is not yanked. Between them the platform tier: only a waived name holds
// a candidate the platform has not accepted for the compiler.
export const orderCandidates = (params: {
  candidates: PackageVersion[];
  keptLockedVersion: Version | null;
  compiler: CompilerIdentity | null;
}): PackageVersion[] =>
{
  return params.candidates.toSorted((left, right) =>
  {
    if (left.version === params.keptLockedVersion)
    {
      return -1;
    }

    if (right.version === params.keptLockedVersion)
    {
      return 1;
    }

    const leftYanked = left.yank !== null;
    const rightYanked = right.yank !== null;

    if (leftYanked !== rightYanked)
    {
      return leftYanked ? 1 : -1;
    }

    const tierOrder = getPlatformTierRank(left, params.compiler) - getPlatformTierRank(right, params.compiler);

    if (tierOrder !== 0)
    {
      return tierOrder;
    }

    // An advisory moves no candidate, as a deprecation moves none: a newer version it does not reach stands first
    // anyway, and an older one is the business of an advisory fix, which says that it goes back.
    return compareVersions(right.version, left.version);
  });
};

// What the range takes of the package by itself: whether a graph with that version stands is the business of the search.
export const judgeRange = (params: {
  context: CandidateContext;
  name: PackageName;
  document: PackageDocument;
  range: Range;
}): RangeJudgment =>
{
  const satisfying = listPublishedVersions(params.document).filter((version) =>
  {
    return isVersionSatisfying(version.version, params.range);
  });

  if (satisfying.length === 0)
  {
    return { kind: 'unsatisfied' };
  }

  const findRefusal = (version: PackageVersion): CandidateRefusal | null =>
  {
    return findCandidateRefusal({ context: params.context, name: params.name, version: version });
  };
  const heldBack = judgeHeldBackVersions(satisfying, findRefusal);

  if (heldBack !== null)
  {
    return { kind: 'held-back', heldBack: heldBack };
  }

  const [version] = orderCandidates({
    candidates: satisfying.filter((candidate) => findRefusal(candidate) === null),
    keptLockedVersion: null,
    compiler: params.context.compiler,
  });

  if (version === undefined)
  {
    throw new Error(`No version of ${params.name} is a candidate, and nothing holds them back.`);
  }

  return { kind: 'taken', version: version };
};

// The too young version whose own wait ends first, whatever the packages below it; null where none of them is too young.
export const findFirstToComeOfAge = (
  versions: RefusedVersion<CandidateRefusal>[],
): RefusedVersion<VersionRefusalTooYoung> | null =>
{
  const [first] = versions
    .flatMap(({ version, reason }): RefusedVersion<VersionRefusalTooYoung>[] =>
    {
      return reason.kind === 'too-young' ? [{ version: version, reason: reason }] : [];
    })
    .toSorted((left, right) => left.reason.remainingMs - right.reason.remainingMs);

  return first ?? null;
};

// Each version with its own reason, newest first.
export const formatHeldBackVersions = (heldBack: HeldBackVersions): string =>
{
  switch (heldBack.kind)
  {
    case 'yanked':
      return formatYankedVersions(heldBack.versions);
    case 'not-accepted':
    case 'too-young':
      return formatShortList(sortVersionsNewestFirst(heldBack.versions).map(formatRefusedVersion));
  }
};
