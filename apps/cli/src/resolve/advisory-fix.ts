import type { AdvisorySeverity } from '@rattlebell/contract/advisories';
import type { BellResult } from '@rattlebell/contract/errors';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { PackageName } from '@rattlebell/contract/names';
import type { PackageDocument, PackageVersion } from '@rattlebell/contract/package-document';
import type { Version } from '@rattlebell/contract/versions';
import type { MoveContext } from '@rattlebell/resolver/range-judgment';
import type { RangeRequirement, SearchBudget } from '@rattlebell/resolver/search';
import type {
  AcceptanceRefusal,
  CandidateContext,
  RefusedVersion,
  ReleaseAgeSettings,
  YoungFix,
  YoungVersion,
  YoungVersionSearchRule,
} from '@rattlebell/resolver/version-refusals';

import { compareSeverities } from '@rattlebell/contract/advisories';
import { setManifestDependencies } from '@rattlebell/contract/manifest';
import { findOwnEntry, listPackageNames } from '@rattlebell/contract/names';
import { isVersionAffected } from '@rattlebell/contract/package-document';
import {
  buildCaretRange,
  buildExactRange,
  compareVersions,
  isVersionSatisfying,
  sortVersionsNewestFirst,
} from '@rattlebell/contract/versions';
import { orderMoves, putPrereleasesLast } from '@rattlebell/resolver/range-judgment';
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
import type { ProjectGraph, ProjectGraphSearch, ResolutionInputs } from './resolve.ts';

import { collectNamesLeadingTo, findLockedVersion, listLockedRegistryVersions } from '../lib/locked-packages.ts';
import { findYoungCall, listFixSteps } from './held-fix.ts';
import { loadAnsweredLockedVersions } from './load-documents.ts';
import { listLockedYoungFixes } from './locked-versions.ts';
import { buildHeldBackWaiver, listExcludingRequirements } from './resolution-errors.ts';
import { searchNeededReleaseAgeExclusions, searchProjectGraph, searchWhileComingOfAge } from './resolve.ts';
import { lockToolchains } from './toolchain-lock.ts';

export type AdvisoryFix = {
  // With the toolchains of the lockfile the fix started from, so an install of it keeps both.
  lockfile: LockfileFormat2;
  // What the lockfile above no longer holds.
  resolved: AffectedVersion[];
  held: HeldFix[];
  // What the lockfile above holds that skips the minimum release age.
  youngFixes: YoungFix[];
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
  // As for searchProjectGraph.
  ageMetVersions?: CandidateContext['ageMetVersions'];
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

// A graph of a search for a reason, with the version the held package has in it.
type ReasonGraph = {
  graph: ProjectGraph;
  version: Version;
};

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

// Those of searchGraphAfterWait for a graph with one young version. A graph with more takes its further steps out of the
// same share, and where that runs out the first graph stands.
const AGE_STEP_SEARCH_COUNT = 1;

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

const hasGoneBack = (lockfile: LockfileFormat2, target: FixTarget): boolean =>
{
  const version = findLockedVersion(lockfile, target.name);

  return version !== null && compareVersions(version, target.lockedVersion) < 0;
};

// The versions a locked package may move to, in the order a search tries them.
const listMoves = (params: {
  context: MoveContext;
  name: PackageName;
  versions: PackageVersion[];
  lockedVersion: Version;
  // Whether an older version may follow the newer ones.
  mayGoBack: boolean;
  areRangesLifted: boolean;
}): PackageVersion[] =>
{
  const { newer, older } = orderMoves({
    context: params.context,
    name: params.name,
    versions: params.versions,
    heldVersion: params.lockedVersion,
  });
  const moves = params.mayGoBack ? [...newer, ...older] : newer;

  return params.areRangesLifted ? putPrereleasesLast(moves) : moves;
};

// The one order of versions of every search of a fix. A target leaves its lock and takes no version an advisory
// reaches; every other package keeps such a version only where it is its lock.
const arrangeFixVersions = (params: {
  context: MoveContext;
  search: FixSearch;
  // As an install orders them.
  versions: PackageVersion[];
  name: PackageName;
}): PackageVersion[] =>
{
  const unaffected = params.versions.filter((version) => !isVersionAffected(version));
  const target = params.search.targets.find((candidate) => candidate.name === params.name);

  if (target !== undefined)
  {
    return listMoves({
      context: params.context,
      name: params.name,
      versions: unaffected,
      lockedVersion: target.lockedVersion,
      mayGoBack: params.search.reach.namesAllowedBack.has(params.name),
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
      context: params.context,
      name: params.name,
      versions: unaffected,
      lockedVersion: lockedVersion,
      mayGoBack: true,
      areRangesLifted: params.search.liftedNames.has(params.name),
    }),
  ];
};

const searchFixGraph = async (
  params: AdvisoryFixParams,
  search: FixSearch,
): Promise<BellResult<ProjectGraphSearch>> =>
{
  return await searchProjectGraph({
    ...params,
    locked: search.lockfile,
    young: search.young,
    ageMetVersions: search.ageMetVersions ?? {},
    targets: new Set(search.targets.map((target) => target.name)),
    liftedNames: search.liftedNames,
    arrangeVersions: (versions, name) =>
    {
      return arrangeFixVersions({ context: params, search: search, versions: versions, name: name });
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
}): Promise<BellResult<ProjectGraphSearch>> =>
{
  const share = takeShare({
    budget: params.budget,
    partsLeft: params.searchesLeft,
    lockfile: params.fix.lockfile,
    searchCount: 1,
  });
  const search = await searchFixGraph(params.fix, {
    lockfile: params.fix.lockfile,
    targets: params.targets,
    reach: params.reach,
    young: { kind: 'wait' },
    liftedNames: new Set(),
    budget: share,
  });

  returnShare(params.budget, share);

  return search;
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

    if (found.value.kind === 'found')
    {
      graph = found.value.graph;

      continue;
    }

    namesAllowedBack.add(target.name);

    if (found.value.kind === 'gave-up')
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

    if (found.value.kind === 'found')
    {
      const forward = await bringTargetsForward({
        fix: params.fix,
        targets: params.targets,
        graph: found.value.graph,
        budget: params.budget,
      });

      return forward.success ? { success: true, value: { kind: 'found', fix: forward.value } } : forward;
    }

    hasGivenUp = found.value.kind === 'gave-up';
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
  const search = await searchFixGraph(fix, {
    lockfile: fix.lockfile,
    targets: [],
    reach: targetsAloneReach,
    young: { kind: 'take' },
    liftedNames: new Set(),
    budget: budget,
  });

  if (!search.success)
  {
    return search;
  }

  return { success: true, value: search.value.kind === 'found' ? search.value.graph.requirements : [] };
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
    youngVersions: [first, ...further],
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

// null where the search finds no graph, or one that lacks the package.
const searchReasonGraph = async (params: {
  fix: AdvisoryFixParams;
  search: FixSearch;
  name: PackageName;
}): Promise<BellResult<ReasonGraph | null>> =>
{
  const found = await searchFixGraph(params.fix, params.search);

  if (!found.success)
  {
    return found;
  }

  if (found.value.kind !== 'found')
  {
    return { success: true, value: null };
  }

  const { graph } = found.value;
  const version = findLockedVersion(graph.lockfile, params.name);

  return { success: true, value: version === null ? null : { graph: graph, version: version } };
};

// The graph the same search takes first while the young versions of its first graph come of age; that first one where it
// holds none, or where no step finds a graph that waits.
const searchGraphAfterWait = async (params: {
  fix: AdvisoryFixParams;
  search: FixSearch;
  name: PackageName;
  first: ReasonGraph;
}): Promise<BellResult<ReasonGraph>> =>
{
  const found = await searchWhileComingOfAge<BellResult<ReasonGraph>>({
    youngVersions: params.first.graph.youngVersions,
    ageMetVersions: {},
    search: async (ageMetVersions) =>
    {
      const step = await searchReasonGraph({
        fix: params.fix,
        search: { ...params.search, young: { kind: 'wait' }, ageMetVersions: ageMetVersions },
        name: params.name,
      });

      if (!step.success)
      {
        return step;
      }

      // A graph without a wait stands already and is not taken, so it tells no time.
      return step.value === null || step.value.graph.youngVersions.length === 0
        ? null
        : { success: true, value: step.value };
    },
  });

  return found ?? { success: true, value: params.first };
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
  const { name } = params.target;

  for (const { young, areRangesLifted } of reasonSearches)
  {
    const search: FixSearch = {
      lockfile: params.fixed.lockfile,
      targets: [params.target],
      reach: {
        mayOthersMove: true,
        namesAllowedBack: new Set(params.tookVersion === null ? [name] : []),
      },
      young: young,
      liftedNames: areRangesLifted ? collectRegistryNamesLeadingTo(params.fixed.lockfile, name) : new Set(),
      budget: params.budget,
    };
    const first = await searchReasonGraph({ fix: params.fix, search: search, name: name });

    if (!first.success)
    {
      return first;
    }

    if (first.value === null)
    {
      continue;
    }

    const found = await searchGraphAfterWait({ fix: params.fix, search: search, name: name, first: first.value });

    if (!found.success)
    {
      return found;
    }

    const { graph, version } = found.value;
    const reason = buildGraphReason(graph, version);
    const youngCall = await loadYoungCall({
      fix: params.fix,
      lockfile: params.fixed.lockfile,
      name: name,
      reason: reason,
      youngVersions: graph.youngVersions,
      budget: params.budget,
    });

    return { success: true, value: { reason: reason, youngCall: youngCall } };
  }

  return { success: true, value: null };
};

// The first one that unsafeDependencies takes, else the first one of a failed proof.
const findWaivableVersion = (
  versions: PackageVersion[],
  refused: RefusedVersion<AcceptanceRefusal>[],
): { version: PackageVersion; refused: RefusedVersion<AcceptanceRefusal>; } | null =>
{
  const waivable = versions.flatMap((version) =>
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
  versions: PackageVersion[];
  refused: RefusedVersion<AcceptanceRefusal>[];
  // Every range on the package.
  requirements: RangeRequirement[];
}): HeldFixReason =>
{
  const waivable = findWaivableVersion(params.versions, params.refused);

  if (waivable === null)
  {
    throw new Error(`The platform holds back no version of ${params.document.name}, so no waiver helps.`);
  }

  const { version, publishedAt } = waivable.version;
  const caretRange = buildCaretRange(version);
  // A waived package takes an accepted version before this one, whatever an advisory says of it.
  const isAffectedAdmitted = listPublishedVersions(params.document).some((published) =>
  {
    return isVersionAffected(published) && isVersionSatisfying(published.version, caretRange);
  });
  // By its age alone, since a version the platform did not accept never skips it.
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
  const unaffected = listPublishedVersions(params.document).filter((version) => !isVersionAffected(version));
  const { newer, older } = orderMoves({
    context: params.fix,
    name: params.target.name,
    versions: unaffected,
    heldVersion: params.target.lockedVersion,
  });
  const wanted = params.tookVersion === null ? [...newer, ...older] : newer;
  const admitted = listVersionsSatisfyingAll(wanted, requirements);
  const judged = admitted.length > 0 ? admitted : putPrereleasesLast(wanted);
  const [first] = judged;

  if (first === undefined)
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
    return findCandidateRefusal({ context: context, document: params.document, version: version });
  });

  switch (heldBack?.kind)
  {
    case 'yanked':
      return { kind: 'yanked', versions: sortVersionsNewestFirst(heldBack.versions).map(({ version }) => version) };
    case 'not-accepted':
      return buildNotAcceptedReason({
        fix: params.fix,
        document: params.document,
        versions: judged,
        refused: sortVersionsNewestFirst(heldBack.versions),
        requirements: requirements,
      });
    case 'too-young':
    case undefined:
    {
      const candidate = judged.find((version) =>
      {
        return findCandidateRefusal({ context: context, document: params.document, version: version }) === null;
      }) ?? first;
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
      searchCount: reasonSearches.length + AGE_STEP_SEARCH_COUNT + YOUNG_CALL_SEARCH_COUNT,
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

const loadPlannedYoungFixes = async (fix: AdvisoryFixParams, lockfile: LockfileFormat2): Promise<YoungFix[]> =>
{
  const locked = await loadAnsweredLockedVersions({
    loadDocument: fix.loadDocument,
    versions: listLockedRegistryVersions(lockfile),
  });

  return listLockedYoungFixes({ locked: locked, root: fix.root, lockfile: lockfile, now: fix.now });
};

// Moves the affected packages inside the ranges of the project to versions no advisory reaches, all of them at once
// where a graph stands so, and leaves every other package at its lock where it can.
export const planAdvisoryFix = async (params: AdvisoryFixParams): Promise<BellResult<AdvisoryFix>> =>
{
  const targets = listFixTargets(params.affected);

  if (targets.length === 0)
  {
    return {
      success: true,
      value: {
        lockfile: params.lockfile,
        resolved: [],
        held: [],
        youngFixes: await loadPlannedYoungFixes(params, params.lockfile),
      },
    };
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
      youngFixes: await loadPlannedYoungFixes(params, lockfile),
    },
  };
};
