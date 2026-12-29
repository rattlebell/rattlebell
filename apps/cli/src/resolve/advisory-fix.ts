import type { AdvisorySeverity } from '@rattlebell/contract/advisories';
import type { CompilerIdentity } from '@rattlebell/contract/compilers';
import type { BellResult } from '@rattlebell/contract/errors';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { PackageName } from '@rattlebell/contract/names';
import type { PackageDocument, PackageVersion } from '@rattlebell/contract/package-document';
import type { Version } from '@rattlebell/contract/versions';
import type { RangeRequirement, SearchBudget } from '@rattlebell/resolver/search';
import type {
  AcceptanceRefusal,
  CandidateContext,
  RefusedVersion,
  ReleaseAgeSettings,
  YoungVersion,
  YoungVersionSearchRule,
} from '@rattlebell/resolver/version-refusals';

import { compareSeverities } from '@rattlebell/contract/advisories';
import { findLockedRegistryPackage } from '@rattlebell/contract/lockfile';
import { setManifestDependencies } from '@rattlebell/contract/manifest';
import { findOwnEntry, listPackageNames } from '@rattlebell/contract/names';
import {
  anyVersionRange,
  buildCaretRange,
  buildExactRange,
  compareVersions,
  isVersionSatisfying,
  sortVersionsNewestFirst,
} from '@rattlebell/contract/versions';
import { getPlatformTierRank } from '@rattlebell/resolver/range-judgment';
import { listVersionsSatisfyingAll, VERSION_TRY_MAX_COUNT } from '@rattlebell/resolver/search';
import {
  buildCandidateContext,
  buildReleaseAgeExclusions,
  findCandidateRefusal,
  findReleaseAgeWait,
  getHelpingList,
  getLastReleaseAgeEnd,
  judgeHeldBackVersions,
  listPublishedVersions,
} from '@rattlebell/resolver/version-refusals';

import type { HeldFix, HeldFixAge, HeldFixReason } from './held-fix.ts';
import type { AffectedVersion } from './locked-versions.ts';
import type { TakingCall } from './release-age-exclusion.ts';
import type { ProjectGraph, ResolutionInputs } from './resolve.ts';

import { collectNamesLeadingTo } from '../lib/locked-packages.ts';
import { findYoungCall, listFixSteps } from './held-fix.ts';
import { buildHeldBackWaiver, listExcludingRequirements } from './resolution-errors.ts';
import { searchNeededReleaseAgeExclusions, searchProjectGraph } from './resolve.ts';
import { lockToolchains } from './toolchain-lock.ts';

export type AdvisoryFix = {
  // With the toolchains of the lockfile the fix started from, so an install of it keeps both.
  lockfile: LockfileFormat2;
  // What the lockfile above no longer holds.
  resolved: AffectedVersion[];
  held: HeldFix[];
};

type AdvisoryFixParams = Omit<ResolutionInputs, 'young' | 'locked' | 'released'> & {
  lockfile: LockfileFormat2;
  // Of the AdvisoryReport of the lockfile.
  affected: AffectedVersion[];
};

// A package an advisory reaches at its locked version.
type FixTarget = {
  name: PackageName;
  lockedVersion: Version;
  // Of its most severe advisory.
  severity: AdvisorySeverity;
};

// How far the packages of a search may move.
type SearchReach = {
  // Whether a locked package that is no target may leave its lock.
  mayOthersMove: boolean;
  // The targets that may go to an older version where no newer one stands.
  namesAllowedBack: Set<PackageName>;
};

type FixSearch = {
  // Whose versions the packages beside the targets try first.
  lockfile: LockfileFormat2;
  targets: FixTarget[];
  reach: SearchReach;
  young: YoungVersionSearchRule;
  liftedNames: Set<PackageName>;
  budget: SearchBudget;
};

// The graph the reasons of the held packages are searched on top of.
type FixedProject = {
  lockfile: LockfileFormat2;
  requirements: RangeRequirement[];
};

type TargetFix = {
  // null where no target moves.
  graph: ProjectGraph | null;
  // The targets that stay locked or go back because a search ran out of tries.
  givenUpNames: Set<PackageName>;
};

type ReachSearch = {
  graph: ProjectGraph | null;
  // Whether it found no graph because it ran out of tries.
  hasGivenUp: boolean;
};

type TargetsSearchFound = {
  kind: 'found';
  fix: TargetFix;
};

type TargetsSearchNone = {
  kind: 'none';
  // Whether the search ran out of tries, so a graph may still exist.
  hasGivenUp: boolean;
};

type TargetsSearch = TargetsSearchFound | TargetsSearchNone;

type FoundReason = {
  reason: HeldFixReason;
  // Of listFixSteps.
  youngCall: TakingCall | null;
};

const targetsAloneReach: SearchReach = { mayOthersMove: false, namesAllowedBack: new Set() };

// What a held package is searched without, the least first. The first graph that stands names the reason.
const reasonSearches: { young: FixSearch['young']; areRangesLifted: boolean; }[] = [
  { young: { kind: 'take' }, areRangesLifted: false },
  { young: { kind: 'wait' }, areRangesLifted: true },
  { young: { kind: 'take' }, areRangesLifted: true },
];

// Those of loadYoungCall where the call names one package: with it released, and with it at its lock.
const YOUNG_CALL_SEARCH_COUNT = 2;

// A search without any conflict takes one try for each package of the graph, so this leaves room for a few conflicts.
const PACKAGE_TRY_MIN_COUNT = 4;

// The reaches of searchTargetsGraph and one search to bring a target forward.
const TARGETS_SEARCH_MIN_COUNT = 4;

const buildFixBudget = (): SearchBudget =>
{
  return { versionTriesLeft: VERSION_TRY_MAX_COUNT };
};

// Takes the share of the next part, a package or one search, out of the budget: an even part of what is left for the
// parts to come, never below what its searches need where no version is in dispute. returnShare gives back what the part
// did not spend.
const takeShare = (params: {
  budget: SearchBudget;
  // This one and those to come.
  partsLeft: number;
  lockfile: LockfileFormat2;
  // The searches the part may run.
  searchCount: number;
}): SearchBudget =>
{
  const evenPart = Math.ceil(params.budget.versionTriesLeft / params.partsLeft);
  const minimum = PACKAGE_TRY_MIN_COUNT * listPackageNames(params.lockfile.packages).length * params.searchCount;
  const versionTries = Math.min(params.budget.versionTriesLeft, Math.max(evenPart, minimum));

  params.budget.versionTriesLeft -= versionTries;

  return { versionTriesLeft: versionTries };
};

const returnShare = (budget: SearchBudget, share: SearchBudget): void =>
{
  budget.versionTriesLeft += share.versionTriesLeft;
};

const hasRunOut = (budget: SearchBudget): boolean =>
{
  return budget.versionTriesLeft <= 0;
};

// The most severe first, else in the order of the lockfile.
const listFixTargets = (affected: AffectedVersion[]): FixTarget[] =>
{
  const targets = new Map<PackageName, FixTarget>();

  for (const { name, version, advisory } of affected)
  {
    const known = targets.get(name);

    if (known === undefined || compareSeverities(known.severity, advisory.severity) < 0)
    {
      targets.set(name, { name: name, lockedVersion: version, severity: advisory.severity });
    }
  }

  return [...targets.values()].toSorted((left, right) => compareSeverities(right.severity, left.severity));
};

const isAffected = (version: PackageVersion): boolean =>
{
  return (version.advisories ?? []).length > 0;
};

const findLockedVersion = (lockfile: LockfileFormat2, name: PackageName): Version | null =>
{
  return findLockedRegistryPackage(lockfile, name)?.version ?? null;
};

const hasGoneBack = (lockfile: LockfileFormat2, target: FixTarget): boolean =>
{
  const version = findLockedVersion(lockfile, target.name);

  return version !== null && compareVersions(version, target.lockedVersion) < 0;
};

// Each part from the locked version on, which stands in neither.
const splitNearestFirst = (
  versions: PackageVersion[],
  lockedVersion: Version,
): { newer: PackageVersion[]; older: PackageVersion[]; } =>
{
  const newestFirst = sortVersionsNewestFirst(versions);

  return {
    newer: newestFirst.filter((version) => compareVersions(version.version, lockedVersion) > 0).toReversed(),
    older: newestFirst.filter((version) => compareVersions(version.version, lockedVersion) < 0),
  };
};

// Of versions no range admitted, since a project takes a prerelease only where its range names one.
const putPrereleasesLast = (versions: PackageVersion[]): PackageVersion[] =>
{
  return [
    ...versions.filter((version) => isVersionSatisfying(version.version, anyVersionRange)),
    ...versions.filter((version) => !isVersionSatisfying(version.version, anyVersionRange)),
  ];
};

// The versions a locked package may move to, in the order a search tries them. Only a waived package has several tiers,
// and an install takes its accepted versions first.
const listMoves = (params: {
  versions: PackageVersion[];
  lockedVersion: Version;
  // Whether an older version may follow the newer ones.
  mayGoBack: boolean;
  compiler: CompilerIdentity | null;
  areRangesLifted: boolean;
}): PackageVersion[] =>
{
  const { newer, older } = splitNearestFirst(params.versions, params.lockedVersion);
  const compareTiers = (left: PackageVersion, right: PackageVersion): number =>
  {
    return getPlatformTierRank(left, params.compiler) - getPlatformTierRank(right, params.compiler);
  };
  const moves = [...newer.toSorted(compareTiers), ...(params.mayGoBack ? older.toSorted(compareTiers) : [])];

  return params.areRangesLifted ? putPrereleasesLast(moves) : moves;
};

// The one order of versions of every search of a fix. A target leaves its lock and takes no version an advisory
// reaches; every other package keeps such a version only where it is its lock.
const arrangeFixVersions = (params: {
  search: FixSearch;
  compiler: CompilerIdentity | null;
  // As an install orders them.
  versions: PackageVersion[];
  name: PackageName;
}): PackageVersion[] =>
{
  const unaffected = params.versions.filter((version) => !isAffected(version));
  const target = params.search.targets.find((candidate) => candidate.name === params.name);

  if (target !== undefined)
  {
    return listMoves({
      versions: unaffected,
      lockedVersion: target.lockedVersion,
      mayGoBack: params.search.reach.namesAllowedBack.has(params.name),
      compiler: params.compiler,
      areRangesLifted: params.search.liftedNames.has(params.name),
    });
  }

  const lockedVersion = findLockedVersion(params.search.lockfile, params.name);

  if (lockedVersion === null)
  {
    return unaffected;
  }

  const locked = params.versions.filter((version) => version.version === lockedVersion);

  // A lock that is no candidate, such as one that is too young, stands in no install either, so its package has to move.
  if (locked.length > 0 && !params.search.reach.mayOthersMove)
  {
    return locked;
  }

  return [
    ...locked,
    ...listMoves({
      versions: unaffected,
      lockedVersion: lockedVersion,
      mayGoBack: true,
      compiler: params.compiler,
      areRangesLifted: params.search.liftedNames.has(params.name),
    }),
  ];
};

const searchFixGraph = async (
  params: AdvisoryFixParams,
  search: FixSearch,
): Promise<BellResult<ProjectGraph | null>> =>
{
  return await searchProjectGraph({
    ...params,
    locked: search.lockfile,
    young: search.young,
    targets: new Set(search.targets.map((target) => target.name)),
    liftedNames: search.liftedNames,
    arrangeVersions: (versions, name) =>
    {
      return arrangeFixVersions({ search: search, compiler: params.compiler, versions: versions, name: name });
    },
    budget: search.budget,
  });
};

// One of the searches of a set of targets, with its share of their budget.
const searchReachGraph = async (params: {
  fix: AdvisoryFixParams;
  targets: FixTarget[];
  reach: SearchReach;
  budget: SearchBudget;
  // This one and those that may follow it on the same budget.
  searchesLeft: number;
}): Promise<BellResult<ReachSearch>> =>
{
  const share = takeShare({
    budget: params.budget,
    partsLeft: params.searchesLeft,
    lockfile: params.fix.lockfile,
    searchCount: 1,
  });
  const graph = await searchFixGraph(params.fix, {
    lockfile: params.fix.lockfile,
    targets: params.targets,
    reach: params.reach,
    young: { kind: 'wait' },
    liftedNames: new Set(),
    budget: share,
  });

  if (!graph.success)
  {
    return graph;
  }

  const hasGivenUp = graph.value === null && hasRunOut(share);

  returnShare(params.budget, share);

  return { success: true, value: { graph: graph.value, hasGivenUp: hasGivenUp } };
};

// Takes the leave to go back from each target that can do without it, the most severe first, so the fewest go back that
// the graph needs. What stands with a set of them going back stands with a larger one too, so one pass is enough.
const bringTargetsForward = async (params: {
  fix: AdvisoryFixParams;
  targets: FixTarget[];
  graph: ProjectGraph;
  budget: SearchBudget;
}): Promise<BellResult<TargetFix>> =>
{
  const namesAllowedBack = new Set(params.targets.map((target) => target.name));
  const givenUpNames = new Set<PackageName>();
  let graph = params.graph;

  for (const [i, target] of params.targets.entries())
  {
    namesAllowedBack.delete(target.name);

    if (!hasGoneBack(graph.lockfile, target))
    {
      continue;
    }

    const found = await searchReachGraph({
      fix: params.fix,
      targets: params.targets,
      reach: { mayOthersMove: true, namesAllowedBack: namesAllowedBack },
      budget: params.budget,
      searchesLeft: params.targets.length - i,
    });

    if (!found.success)
    {
      return found;
    }

    if (found.value.graph !== null)
    {
      graph = found.value.graph;

      continue;
    }

    namesAllowedBack.add(target.name);

    if (found.value.hasGivenUp)
    {
      givenUpNames.add(target.name);
    }
  }

  return { success: true, value: { graph: graph, givenUpNames: givenUpNames } };
};

// A graph in which every one of the targets leaves its lock.
const searchTargetsGraph = async (params: {
  fix: AdvisoryFixParams;
  targets: FixTarget[];
  budget: SearchBudget;
}): Promise<BellResult<TargetsSearch>> =>
{
  // The last one admits every graph the ones before it admit, so it alone says whether there is none.
  const reaches: SearchReach[] = [
    targetsAloneReach,
    { mayOthersMove: true, namesAllowedBack: new Set() },
    { mayOthersMove: true, namesAllowedBack: new Set(params.targets.map((target) => target.name)) },
  ];
  let hasGivenUp = false;

  for (const [i, reach] of reaches.entries())
  {
    const found = await searchReachGraph({
      fix: params.fix,
      targets: params.targets,
      reach: reach,
      budget: params.budget,
      // bringTargetsForward counts as one more.
      searchesLeft: reaches.length + 1 - i,
    });

    if (!found.success)
    {
      return found;
    }

    if (found.value.graph !== null)
    {
      const forward = await bringTargetsForward({
        fix: params.fix,
        targets: params.targets,
        graph: found.value.graph,
        budget: params.budget,
      });

      return forward.success ? { success: true, value: { kind: 'found', fix: forward.value } } : forward;
    }

    hasGivenUp = found.value.hasGivenUp;
  }

  return { success: true, value: { kind: 'none', hasGivenUp: hasGivenUp } };
};

// One by one, the most severe first. What stands in no graph with those that joined before it stands in none with those
// that join after it either, so no further target can join the result where no search ran out.
const joinTargets = async (params: {
  fix: AdvisoryFixParams;
  targets: FixTarget[];
  // Whether the search of all targets at once, which found no graph, ran out of tries.
  hasGivenUpOnAll: boolean;
}): Promise<BellResult<TargetFix>> =>
{
  const budget = buildFixBudget();
  // Of the targets that did not join.
  const givenUpNames = new Set<PackageName>();
  let joined: FixTarget[] = [];
  let joinedFix: TargetFix = { graph: null, givenUpNames: new Set() };

  for (const [i, target] of params.targets.entries())
  {
    const candidates = [...joined, target];

    // The search of all targets at once answered this one already.
    if (candidates.length === params.targets.length)
    {
      if (params.hasGivenUpOnAll)
      {
        givenUpNames.add(target.name);
      }

      break;
    }

    const share = takeShare({
      budget: budget,
      partsLeft: params.targets.length - i,
      lockfile: params.fix.lockfile,
      searchCount: TARGETS_SEARCH_MIN_COUNT,
    });
    const found = await searchTargetsGraph({ fix: params.fix, targets: candidates, budget: share });

    if (!found.success)
    {
      return found;
    }

    switch (found.value.kind)
    {
      case 'found':
        joined = candidates;
        joinedFix = found.value.fix;
        break;
      case 'none':
        if (found.value.hasGivenUp)
        {
          givenUpNames.add(target.name);
        }

        break;
    }

    returnShare(budget, share);
  }

  return {
    success: true,
    value: { graph: joinedFix.graph, givenUpNames: new Set([...joinedFix.givenUpNames, ...givenUpNames]) },
  };
};

const searchTargetFix = async (fix: AdvisoryFixParams, targets: FixTarget[]): Promise<BellResult<TargetFix>> =>
{
  const found = await searchTargetsGraph({ fix: fix, targets: targets, budget: buildFixBudget() });

  if (!found.success)
  {
    return found;
  }

  switch (found.value.kind)
  {
    case 'found':
      return { success: true, value: found.value.fix };
    case 'none':
      return await joinTargets({ fix: fix, targets: targets, hasGivenUpOnAll: found.value.hasGivenUp });
  }
};

// The ranges of the locked graph as it stands, also where one of its locks is too young by now; none where the project
// changed since, so no graph with these locks stands.
const loadLockedRequirements = async (
  fix: AdvisoryFixParams,
  budget: SearchBudget,
): Promise<BellResult<RangeRequirement[]>> =>
{
  const graph = await searchFixGraph(fix, {
    lockfile: fix.lockfile,
    targets: [],
    reach: targetsAloneReach,
    young: { kind: 'take' },
    liftedNames: new Set(),
    budget: budget,
  });

  return graph.success ? { success: true, value: graph.value?.requirements ?? [] } : graph;
};

// Less the path dependencies, which have no document to load.
const collectRegistryNamesLeadingTo = (lockfile: LockfileFormat2, name: PackageName): Set<PackageName> =>
{
  const names = [...collectNamesLeadingTo(lockfile.packages, name)];

  return new Set(names.filter((leadingName) => findLockedVersion(lockfile, leadingName) !== null));
};

const buildHeldFixAge = (youngVersions: YoungVersion[]): HeldFixAge | null =>
{
  const [first, ...further] = youngVersions;

  if (first === undefined)
  {
    return null;
  }

  const { comesOfAgeAt, remainingMs } = getLastReleaseAgeEnd([first, ...further]);

  return {
    wait: { comesOfAgeAt: comesOfAgeAt, remainingMs: remainingMs },
    entries: buildReleaseAgeExclusions(youngVersions.map((young) => young.name)),
  };
};

const buildGraphReason = (graph: ProjectGraph, version: Version): HeldFixReason =>
{
  const releaseAge = buildHeldFixAge(graph.youngVersions);

  if (graph.rangeChanges.length > 0)
  {
    return { kind: 'out-of-range', version: version, rangeChanges: graph.rangeChanges, releaseAge: releaseAge };
  }

  // Without a wait the graph stands as it is, but not beside what the fix chose for a more severe package.
  return releaseAge === null
    ? { kind: 'no-graph', version: version, hasGivenUp: false }
    : { kind: 'too-young', version: version, releaseAge: releaseAge };
};

// The call of bell add --allow-young after which bell audit --fix takes the graph of the reason: its entries, beside
// those of the project, admit every young version of that graph. null where the call fails or takes something else.
const loadYoungCall = async (params: {
  fix: AdvisoryFixParams;
  lockfile: LockfileFormat2;
  name: PackageName;
  reason: HeldFixReason;
  // Those of the graph of the reason.
  youngVersions: YoungVersion[];
  budget: SearchBudget;
}): Promise<TakingCall | null> =>
{
  const call = findYoungCall({ manifest: params.fix.root, name: params.name, reason: params.reason });

  if (call === null)
  {
    return null;
  }

  const root = setManifestDependencies(params.fix.root, call);
  const needed = await searchNeededReleaseAgeExclusions({
    ...params.fix,
    root: root,
    locked: params.lockfile,
    released: new Set(call.entries.map(([name]) => name)),
    budget: params.budget,
  });

  if (needed === null)
  {
    return null;
  }

  const settings: ReleaseAgeSettings = {
    minimumReleaseAgeHours: root.minimumReleaseAgeHours,
    minimumReleaseAgeExclude: [...root.minimumReleaseAgeExclude, ...needed.entries],
  };
  const areAllAdmitted = params.youngVersions.every(({ name, publishedAt }) =>
  {
    return findReleaseAgeWait({
      settings: settings,
      now: params.fix.now,
      name: name,
      publishedAt: publishedAt,
    }) === null;
  });

  return areAllAdmitted ? call : null;
};

// null where no graph stands without the age and the ranges either, or where it lacks the package altogether.
const searchReason = async (params: {
  fix: AdvisoryFixParams;
  fixed: FixedProject;
  target: FixTarget;
  tookVersion: Version | null;
  budget: SearchBudget;
}): Promise<BellResult<FoundReason | null>> =>
{
  for (const search of reasonSearches)
  {
    const graph = await searchFixGraph(params.fix, {
      lockfile: params.fixed.lockfile,
      targets: [params.target],
      reach: {
        mayOthersMove: true,
        namesAllowedBack: new Set(params.tookVersion === null ? [params.target.name] : []),
      },
      young: search.young,
      liftedNames: search.areRangesLifted
        ? collectRegistryNamesLeadingTo(params.fixed.lockfile, params.target.name)
        : new Set(),
      budget: params.budget,
    });

    if (!graph.success)
    {
      return graph;
    }

    const version = graph.value === null ? null : findLockedVersion(graph.value.lockfile, params.target.name);

    if (graph.value !== null && version !== null)
    {
      const reason = buildGraphReason(graph.value, version);
      const youngCall = await loadYoungCall({
        fix: params.fix,
        lockfile: params.fixed.lockfile,
        name: params.target.name,
        reason: reason,
        youngVersions: graph.value.youngVersions,
        budget: params.budget,
      });

      return { success: true, value: { reason: reason, youngCall: youngCall } };
    }
  }

  return { success: true, value: null };
};

// The nearest one that unsafeDependencies takes, else the nearest one of a failed proof.
const findWaivableVersion = (
  nearestFirst: PackageVersion[],
  refused: RefusedVersion<AcceptanceRefusal>[],
): { version: PackageVersion; refused: RefusedVersion<AcceptanceRefusal>; } | null =>
{
  const waivable = nearestFirst.flatMap((version) =>
  {
    const found = refused.find((candidate) => candidate.version === version.version);

    return found === undefined ? [] : [{ version: version, refused: found }];
  });

  return waivable.find((candidate) => getHelpingList([candidate.refused]) === 'unsafeDependencies')
    ?? waivable[0]
    ?? null;
};

const buildNotAcceptedReason = (params: {
  fix: AdvisoryFixParams;
  document: PackageDocument;
  // In the order to take them.
  nearestFirst: PackageVersion[];
  refused: RefusedVersion<AcceptanceRefusal>[];
  // Every range on the package.
  requirements: RangeRequirement[];
}): HeldFixReason =>
{
  const waivable = findWaivableVersion(params.nearestFirst, params.refused);

  if (waivable === null)
  {
    throw new Error(`The platform holds back no version of ${params.document.name}, so no waiver helps.`);
  }

  const { version, publishedAt } = waivable.version;
  const caretRange = buildCaretRange(version);
  // A waived package takes an accepted version before this one, whatever an advisory says of it.
  const isAffectedAdmitted = listPublishedVersions(params.document).some((published) =>
  {
    return isAffected(published) && isVersionSatisfying(published.version, caretRange);
  });
  const isYoung = findReleaseAgeWait({
    settings: params.fix.root,
    now: params.fix.now,
    name: params.document.name,
    publishedAt: publishedAt,
  }) !== null;
  const hasOverride = findOwnEntry(params.fix.root.overrides, params.document.name) !== null;

  return {
    kind: 'not-accepted',
    version: version,
    versions: params.refused,
    waiver: buildHeldBackWaiver(
      {
        name: params.document.name,
        unaccepted: [waivable.refused],
        commandRange: isAffectedAdmitted ? buildExactRange(version) : caretRange,
      },
      { young: { kind: isYoung ? 'take' : 'wait' }, registry: params.fix.registry },
    ),
    // The call writes the range of the project itself, which an override holds in place of.
    requirements: listExcludingRequirements({
      name: params.document.name,
      version: version,
      requirements: params.requirements,
    }).filter((requirement) => requirement.requester.kind !== 'root' || hasOverride),
  };
};

// Why the package is held where no search found a graph, as its document and the ranges on it tell.
const buildDocumentReason = (params: {
  fix: AdvisoryFixParams;
  document: PackageDocument;
  target: FixTarget;
  tookVersion: Version | null;
  requirements: RangeRequirement[];
  // Whether a search for the package ran out of tries, so a graph may still exist.
  hasGivenUp: boolean;
}): HeldFixReason =>
{
  const requirements = params.requirements.filter((requirement) => requirement.name === params.target.name);
  const unaffected = listPublishedVersions(params.document).filter((version) => !isAffected(version));
  const { newer, older } = splitNearestFirst(unaffected, params.target.lockedVersion);
  const wanted = params.tookVersion === null ? [...newer, ...older] : newer;
  const admitted = listVersionsSatisfyingAll(wanted, requirements);
  const judged = admitted.length > 0 ? admitted : putPrereleasesLast(wanted);
  const [nearest] = judged;

  if (nearest === undefined)
  {
    return { kind: 'none-published' };
  }

  // A search took the young versions already and found no graph, so the age is not what holds one back.
  const context: CandidateContext = buildCandidateContext({
    root: params.fix.root,
    compiler: params.fix.compiler,
    now: params.fix.now,
    young: { kind: 'take' },
  });
  const heldBack = judgeHeldBackVersions(judged, (version) =>
  {
    return findCandidateRefusal({ context: context, name: params.target.name, version: version });
  });

  switch (heldBack?.kind)
  {
    case 'yanked':
      return { kind: 'yanked', versions: sortVersionsNewestFirst(heldBack.versions).map(({ version }) => version) };
    case 'not-accepted':
      return buildNotAcceptedReason({
        fix: params.fix,
        document: params.document,
        nearestFirst: judged,
        refused: sortVersionsNewestFirst(heldBack.versions),
        requirements: requirements,
      });
    case 'too-young':
    case undefined:
    {
      const candidate = judged.find((version) =>
      {
        return findCandidateRefusal({ context: context, name: params.target.name, version: version }) === null;
      }) ?? nearest;
      // An override holds in place of the range of a registry package.
      const keepingOut = findOwnEntry(params.fix.root.overrides, params.target.name) === null
        ? listExcludingRequirements({
          name: params.target.name,
          version: candidate.version,
          requirements: requirements,
        }).filter((requirement) => requirement.requester.kind === 'registry')
        : [];

      return keepingOut.length === 0 || params.hasGivenUp
        ? { kind: 'no-graph', version: candidate.version, hasGivenUp: params.hasGivenUp }
        : { kind: 'kept-out', version: candidate.version, requirements: keepingOut };
    }
  }
};

const loadHeldFix = async (params: {
  fix: AdvisoryFixParams;
  fixed: FixedProject;
  target: FixTarget;
  tookVersion: Version | null;
  // Whether the search for a fix of the package ran out of tries; it is not searched any further then.
  hasGivenUp: boolean;
  budget: SearchBudget;
}): Promise<BellResult<HeldFix>> =>
{
  const document = await params.fix.loadDocument(params.target.name);

  if (!document.success)
  {
    return document;
  }

  const searched = params.hasGivenUp ? { success: true as const, value: null } : await searchReason(params);

  if (!searched.success)
  {
    return searched;
  }

  const found: FoundReason = searched.value ?? {
    reason: buildDocumentReason({
      fix: params.fix,
      document: document.value,
      target: params.target,
      tookVersion: params.tookVersion,
      requirements: params.fixed.requirements,
      hasGivenUp: params.hasGivenUp || hasRunOut(params.budget),
    }),
    youngCall: null,
  };

  return {
    success: true,
    value: {
      name: params.target.name,
      lockedVersion: params.target.lockedVersion,
      tookVersion: params.tookVersion,
      reason: found.reason,
      steps: listFixSteps({
        manifest: params.fix.root,
        registry: params.fix.registry,
        name: params.target.name,
        tookVersion: params.tookVersion,
        reason: found.reason,
        youngCall: found.youngCall,
      }),
    },
  };
};

type HeldTarget = {
  target: FixTarget;
  tookVersion: Version | null;
};

// Those the lockfile leaves at their locks, and those it moves to an older version.
const listHeldTargets = (targets: FixTarget[], lockfile: LockfileFormat2): HeldTarget[] =>
{
  return targets.flatMap((target): HeldTarget[] =>
  {
    const version = findLockedVersion(lockfile, target.name);

    if (version === null || compareVersions(version, target.lockedVersion) > 0)
    {
      return [];
    }

    return [{ target: target, tookVersion: version === target.lockedVersion ? null : version }];
  });
};

const loadHeldFixes = async (params: {
  fix: AdvisoryFixParams;
  lockfile: LockfileFormat2;
  targetFix: TargetFix;
  heldTargets: HeldTarget[];
}): Promise<BellResult<HeldFix[]>> =>
{
  if (params.heldTargets.length === 0)
  {
    return { success: true, value: [] };
  }

  const budget = buildFixBudget();
  const requirements: BellResult<RangeRequirement[]> = params.targetFix.graph === null
    ? await loadLockedRequirements(params.fix, budget)
    : { success: true, value: params.targetFix.graph.requirements };

  if (!requirements.success)
  {
    return requirements;
  }

  const held: HeldFix[] = [];

  for (const [i, { target, tookVersion }] of params.heldTargets.entries())
  {
    const share = takeShare({
      budget: budget,
      partsLeft: params.heldTargets.length - i,
      lockfile: params.lockfile,
      searchCount: reasonSearches.length + YOUNG_CALL_SEARCH_COUNT,
    });
    const heldFix = await loadHeldFix({
      fix: params.fix,
      fixed: { lockfile: params.lockfile, requirements: requirements.value },
      target: target,
      tookVersion: tookVersion,
      hasGivenUp: params.targetFix.givenUpNames.has(target.name),
      budget: share,
    });

    if (!heldFix.success)
    {
      return heldFix;
    }

    held.push(heldFix.value);
    returnShare(budget, share);
  }

  return { success: true, value: held };
};

// Moves the affected packages inside the ranges of the project to versions no advisory reaches, all of them at once
// where a graph stands so, and leaves every other package at its lock where it can.
export const planAdvisoryFix = async (params: AdvisoryFixParams): Promise<BellResult<AdvisoryFix>> =>
{
  const targets = listFixTargets(params.affected);

  if (targets.length === 0)
  {
    return { success: true, value: { lockfile: params.lockfile, resolved: [], held: [] } };
  }

  const targetFix = await searchTargetFix(params, targets);

  if (!targetFix.success)
  {
    return targetFix;
  }

  const lockfile = targetFix.value.graph === null
    ? params.lockfile
    : lockToolchains(targetFix.value.graph.lockfile, {
      toolchain: params.lockfile.toolchain ?? null,
      macToolchain: params.lockfile.macToolchain ?? null,
    });
  const held = await loadHeldFixes({
    fix: params,
    lockfile: lockfile,
    targetFix: targetFix.value,
    heldTargets: listHeldTargets(targets, lockfile),
  });

  if (!held.success)
  {
    return held;
  }

  return {
    success: true,
    value: {
      lockfile: lockfile,
      resolved: params.affected.filter(({ name, version }) => findLockedVersion(lockfile, name) !== version),
      held: held.value,
    },
  };
};
