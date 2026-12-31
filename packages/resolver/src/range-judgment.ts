import type { CompilerIdentity } from '@rattlebell/contract/compilers';
import type { PackageName } from '@rattlebell/contract/names';
import type { PackageDocument, PackageVersion, VersionCheckJudgment } from '@rattlebell/contract/package-document';
import type { Range, Version } from '@rattlebell/contract/versions';

import { getVersionCheckJudgment } from '@rattlebell/contract/package-document';
import {
  compareVersions,
  isPrerelease,
  isVersionSatisfying,
  sortVersionsNewestFirst,
} from '@rattlebell/contract/versions';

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
  findReleaseAgeWait,
  formatRefusedVersion,
  formatYankedVersions,
  judgeHeldBackVersions,
  listOfferedVersions,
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

export type MoveContext = Pick<CandidateContext, 'root' | 'compiler' | 'now'>;

// Of the versions a package may move to from the one it holds, which stands in neither part.
type OrderedMoves = {
  newer: PackageVersion[];
  older: PackageVersion[];
};

// The order in which a search for the fix of an advisory tries the versions of a package: each part nearest first, the
// newer ones that are too young by their age alone after the others. Only a waived package has several platform tiers,
// and an install takes its accepted versions first.
export const orderMoves = (params: {
  context: MoveContext;
  name: PackageName;
  versions: PackageVersion[];
  heldVersion: Version;
}): OrderedMoves =>
{
  const isYoung = (version: PackageVersion): boolean =>
  {
    return findReleaseAgeWait({
      settings: params.context.root,
      now: params.context.now,
      name: params.name,
      publishedAt: version.publishedAt,
    }) !== null;
  };
  const compareTiers = (left: PackageVersion, right: PackageVersion): number =>
  {
    return getPlatformTierRank(left, params.context.compiler) - getPlatformTierRank(right, params.context.compiler);
  };
  const newestFirst = sortVersionsNewestFirst(params.versions);
  const newer = newestFirst.filter(({ version }) => compareVersions(version, params.heldVersion) > 0).toReversed();
  const older = newestFirst.filter(({ version }) => compareVersions(version, params.heldVersion) < 0);
  const newerOldEnoughFirst = [...newer.filter((version) => !isYoung(version)), ...newer.filter(isYoung)];

  return { newer: newerOldEnoughFirst.toSorted(compareTiers), older: older.toSorted(compareTiers) };
};

// The same order among the releases and among the prereleases. For versions no range admitted, since a project takes a
// prerelease only where its range names one.
export const putPrereleasesLast = (versions: PackageVersion[]): PackageVersion[] =>
{
  return [
    ...versions.filter((version) => !isPrerelease(version.version)),
    ...versions.filter((version) => isPrerelease(version.version)),
  ];
};

// What the range takes of the package by itself: whether a graph with that version stands is the business of the search.
export const judgeRange = (params: {
  context: CandidateContext;
  document: PackageDocument;
  range: Range;
}): RangeJudgment =>
{
  const satisfying = listOfferedVersions(params).filter((version) =>
  {
    return isVersionSatisfying(version.version, params.range);
  });

  if (satisfying.length === 0)
  {
    return { kind: 'unsatisfied' };
  }

  const findRefusal = (version: PackageVersion): CandidateRefusal | null =>
  {
    return findCandidateRefusal({ context: params.context, document: params.document, version: version });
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
    throw new Error(`No version of ${params.document.name} is a candidate, and nothing holds them back.`);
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
