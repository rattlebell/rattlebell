import type { DependencyCombination } from '@rattlebell/contract/checks';
import type { BellErrorCode } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { ResolvableVersionCandidate } from '@rattlebell/contract/package-document';
import type { RattleRevision } from '@rattlebell/contract/toolchains';
import type { Range, Version } from '@rattlebell/contract/versions';

import type { SearchBudget, SearchCandidate, SearchConflictCause, SearchOutcomeWithinBounds } from './search.ts';
import type { KnownPackageVersions } from './version-set.ts';

import { listPackageNames, listSortedPackageEntries } from '@rattlebell/contract/names';
import { isVersionResolvable } from '@rattlebell/contract/package-document';
import { sortVersionsNewestFirst } from '@rattlebell/contract/versions';

import { memoizeLoad } from './memoize-load.ts';
import { buildUnresolvableReason, findContradictedCombinations, searchDependencies } from './search.ts';

// The versions all searches of one resolution may try together, because each version below can start searches of its own.
// A chain of n queued checks takes n(n+1)/2 tries, so the bound holds one of about 630; measured, 500 took 125,250 tries
// in about 36 s. Packages that contradict each other end at the bound of one search before they reach this one.
const PLATFORM_CHECK_VERSION_TRY_MAX_COUNT = 200_000;

// Waits for its start, or is still to come: the first check of a version just published, or a further one of an
// accepted version with newer versions below it.
type PendingCheckQueued = {
  kind: 'queued';
};

// Its versions were fixed when it started, so a newer version below reaches only the check after it.
type PendingCheckRunning = {
  kind: 'running';
  dependencies: DependencyCombination;
};

export type PendingCheck = PendingCheckQueued | PendingCheckRunning;

// What the platform says of a version with one compiler. The registry has to show an acceptance together with the
// further checks it queues for the versions above: in between, a check would build with a combination that one replaces.
export type PlatformCheckFacts = {
  // Empty while the platform has accepted the version with none.
  acceptedCombinations: DependencyCombination[];
  // null when no check is to come.
  pendingCheck: PendingCheck | null;
};

type DependingVersion = ResolvableVersionCandidate & {
  dependencies: Record<PackageName, Range>;
};

// A version and its check with the one compiler of the check under resolution. A check never uses what another compiler
// accepted, so the caller picks the facts of its own compiler, and no compiler is named here.
export type CheckedVersionFacts = DependingVersion & {
  // null where the compiler never accepted the version, and no check of it is to come.
  checkFacts: PlatformCheckFacts | null;
};

/** @deprecated Replaced by CheckedVersionFacts, whose facts the caller picks by the identity of a compiler. */
export type VersionFacts = DependingVersion & {
  // A toolchain without an entry never accepted the version, and no check of it is to come.
  platformChecks: Record<RattleRevision, PlatformCheckFacts>;
};

export type AwaitedVersion = {
  name: PackageName;
  version: Version;
};

type PlatformCheckResolutionResolved = {
  kind: 'resolved';
  dependencies: DependencyCombination;
};

type PlatformCheckResolutionWaiting = {
  kind: 'waiting';
  // Empty when no pending check can help: the check stays pending until another version is accepted.
  waitsFor: AwaitedVersion[];
};

type PlatformCheckResolutionUnresolvable = {
  kind: 'unresolvable';
  code: Extract<BellErrorCode, 'version-unsatisfied' | 'version-yanked' | 'resolution-conflict'>;
};

// A search reached its bound. That proves nothing about the version: the same question can resolve once the versions
// below it changed.
type PlatformCheckResolutionGaveUp = {
  kind: 'gave-up';
};

export type PlatformCheckResolution =
  | PlatformCheckResolutionResolved
  | PlatformCheckResolutionWaiting
  | PlatformCheckResolutionUnresolvable
  | PlatformCheckResolutionGaveUp;

// Thrown through every search above, because they nest through loadCombinations, and one that went on would take the
// missing answer for a graph that does not exist.
class SearchGaveUpError extends Error
{}

type CheckableCandidate = SearchCandidate & {
  name: PackageName;
  checkFacts: PlatformCheckFacts;
};

// The newest graph below a version once the pending checks in it are accepted, so the one its next check builds with.
type ExpectedGraph = {
  dependencies: DependencyCombination;
  awaitedCandidates: CheckableCandidate[];
};

type DependentVersion = {
  name: PackageName;
  version: Version;
  dependencies: Record<PackageName, Range>;
};

type ResolutionContext = {
  loadVersionsOnce: (name: PackageName) => Promise<CheckedVersionFacts[]>;
  // By name and version; null for a version no graph stands below.
  expectedGraphs: Map<string, ExpectedGraph | null>;
  // By name and version: a pending check of theirs counts as none.
  passedOverKeys: Set<string>;
  budget: SearchBudget;
  knownPackageVersions: KnownPackageVersions;
};

const formatVersionKey = (name: PackageName, version: Version): string =>
{
  return `${name}@${version}`;
};

const listResolvableVersions = (versions: CheckedVersionFacts[]): CheckedVersionFacts[] =>
{
  return sortVersionsNewestFirst(versions.filter(isVersionResolvable));
};

const searchBelow = async <TCandidate extends SearchCandidate>(params: {
  context: ResolutionContext;
  dependent: DependentVersion;
  loadCandidates: (name: PackageName) => Promise<TCandidate[]>;
}): Promise<SearchOutcomeWithinBounds<TCandidate, never>> =>
{
  const outcome = await searchDependencies<TCandidate, never>({
    fixedNames: new Set([params.dependent.name]),
    overrides: {},
    requirements: listSortedPackageEntries(params.dependent.dependencies).map(([name, range]) =>
    {
      return { name: name, declaredRange: range, requester: { kind: 'root', name: params.dependent.name } };
    }),
    decidedFirst: new Set(),
    loadCandidates: async (name) =>
    {
      return { success: true, value: await params.loadCandidates(name) };
    },
    budget: params.context.budget,
    knownPackageVersions: params.context.knownPackageVersions,
  });

  if (outcome.kind === 'gave-up')
  {
    throw new SearchGaveUpError(`The search below ${params.dependent.name} gave up.`);
  }

  return outcome;
};

const isVersionAwaited = (
  candidate: CheckableCandidate,
  decisions: Map<PackageName, CheckableCandidate>,
): boolean =>
{
  const isAcceptedInGraph = findContradictedCombinations(candidate.checkFacts.acceptedCombinations, decisions) === null;

  return candidate.checkFacts.pendingCheck !== null && !isAcceptedInGraph;
};

const buildExpectedGraph = (decisions: Map<PackageName, CheckableCandidate>): ExpectedGraph =>
{
  const entries = listSortedPackageEntries(Object.fromEntries(decisions));

  return {
    dependencies: Object.fromEntries(entries.map(([name, candidate]) => [name, candidate.version.version])),
    awaitedCandidates: entries
      .map(([, candidate]) => candidate)
      .filter((candidate) => isVersionAwaited(candidate, decisions)),
  };
};

const findExpectedGraph = async (
  context: ResolutionContext,
  dependent: DependentVersion,
): Promise<ExpectedGraph | null> =>
{
  const outcome = await searchBelow({
    context: context,
    dependent: dependent,
    loadCandidates: (name) => loadCheckableCandidates(context, name),
  });

  switch (outcome.kind)
  {
    case 'resolved':
      return buildExpectedGraph(outcome.decisions);
    case 'conflict':
      return null;
    case 'aborted':
      return outcome.error;
  }
};

const findExpectedGraphOnce = async (
  context: ResolutionContext,
  dependent: DependentVersion,
): Promise<ExpectedGraph | null> =>
{
  const key = formatVersionKey(dependent.name, dependent.version);
  const known = context.expectedGraphs.get(key);

  if (known !== undefined)
  {
    return known;
  }

  // Ends the recursion where packages depend on each other crosswise: a version met again further down counts without
  // its expected graph. No answer names a wrong graph by it, but a wait can be missed, which pays one check twice.
  context.expectedGraphs.set(key, null);

  const expected = await findExpectedGraph(context, dependent);

  context.expectedGraphs.set(key, expected);

  return expected;
};

// Every combination the version is accepted with, or will be once the checks to come are through.
const loadExpectedCombinations = async (params: {
  context: ResolutionContext;
  name: PackageName;
  version: CheckedVersionFacts;
  checkFacts: PlatformCheckFacts;
}): Promise<DependencyCombination[]> =>
{
  const combinations = [...params.checkFacts.acceptedCombinations];
  const expected = await findExpectedGraphOnce(params.context, {
    name: params.name,
    version: params.version.version,
    dependencies: params.version.dependencies,
  });

  if (params.checkFacts.pendingCheck?.kind === 'running')
  {
    combinations.push(params.checkFacts.pendingCheck.dependencies);
  }

  // Without a check to come, of the version or below it, nothing accepts the version with its newest graph any more.
  if (expected !== null && (params.checkFacts.pendingCheck !== null || expected.awaitedCandidates.length > 0))
  {
    combinations.push(expected.dependencies);
  }

  return combinations;
};

const loadCheckableCandidates = async (
  context: ResolutionContext,
  name: PackageName,
): Promise<CheckableCandidate[]> =>
{
  const versions = listResolvableVersions(await context.loadVersionsOnce(name));

  return versions.flatMap((version) =>
  {
    if (version.checkFacts === null)
    {
      return [];
    }

    const isPassedOver = context.passedOverKeys.has(formatVersionKey(name, version.version));
    const checkFacts = isPassedOver ? { ...version.checkFacts, pendingCheck: null } : version.checkFacts;

    if (checkFacts.acceptedCombinations.length === 0 && checkFacts.pendingCheck === null)
    {
      return [];
    }

    return [{
      name: name,
      version: version,
      checkFacts: checkFacts,
      loadCombinations: () =>
      {
        return loadExpectedCombinations({ context: context, name: name, version: version, checkFacts: checkFacts });
      },
    }];
  });
};

const loadUnresolvableCode = async (
  context: ResolutionContext,
  cause: SearchConflictCause,
): Promise<PlatformCheckResolutionUnresolvable['code']> =>
{
  if (cause.kind === 'name-taken' || cause.kind === 'combination-missing')
  {
    return 'resolution-conflict';
  }

  const versions = await context.loadVersionsOnce(cause.name);
  const reason = buildUnresolvableReason({
    published: versions.filter((version) => version.state === 'published'),
    requirements: cause.requirements,
    findRefusal: (satisfying) => satisfying.every((version) => version.yank !== null) ? 'version-yanked' : null,
  });

  switch (reason.kind)
  {
    case 'unsatisfied':
      return 'version-unsatisfied';
    case 'refused':
      return reason.refusal;
    case 'conflict':
    case 'unrefused':
      return 'resolution-conflict';
  }
};

const buildWaiting = (graph: ExpectedGraph): PlatformCheckResolutionWaiting =>
{
  const waitsFor = graph.awaitedCandidates.map((candidate) =>
  {
    return { name: candidate.name, version: candidate.version.version };
  });

  return { kind: 'waiting', waitsFor: waitsFor };
};

// Tells the graph only acceptances are missing for from the one no acceptance can mend.
const resolveWithoutExpectedGraph = async (
  context: ResolutionContext,
  dependent: DependentVersion,
): Promise<PlatformCheckResolution> =>
{
  // In a circle, a version below can be expected with nothing but a graph that leads back to this one. Its own check
  // can still build with an older graph, so the answer names it: this search leaves the combinations aside.
  const unboundOutcome = await searchBelow({
    context: context,
    dependent: dependent,
    loadCandidates: async (name) =>
    {
      return (await loadCheckableCandidates(context, name)).map((candidate) =>
      {
        return { ...candidate, loadCombinations: null };
      });
    },
  });

  if (unboundOutcome.kind === 'resolved')
  {
    return buildWaiting(buildExpectedGraph(unboundOutcome.decisions));
  }

  const outcome = await searchBelow({
    context: context,
    dependent: dependent,
    loadCandidates: async (name) =>
    {
      return listResolvableVersions(await context.loadVersionsOnce(name)).map((version) =>
      {
        return { version: version, loadCombinations: null };
      });
    },
  });

  switch (outcome.kind)
  {
    case 'resolved':
      return { kind: 'waiting', waitsFor: [] };
    case 'conflict':
      return { kind: 'unresolvable', code: await loadUnresolvableCode(context, outcome.causes[0]) };
    case 'aborted':
      return outcome.error;
  }
};

// A running check awaits nothing any more; a version without a known graph counts as the one that awaits the most.
const countAwaitedVersions = (
  knownGraphs: ResolutionContext['expectedGraphs'],
  candidate: CheckableCandidate,
): number =>
{
  if (candidate.checkFacts.pendingCheck?.kind === 'running')
  {
    return 0;
  }

  const known = knownGraphs.get(formatVersionKey(candidate.name, candidate.version.version));

  return known?.awaitedCandidates.length ?? Number.MAX_SAFE_INTEGER;
};

// Where the waits form no circle, the first version awaits nothing, so the walk ends before the costly ones. The known
// graphs only order the walk, because in a circle a graph depends on the version the search started from.
const sortLeastAwaitingFirst = (
  knownGraphs: ResolutionContext['expectedGraphs'],
  candidates: CheckableCandidate[],
): CheckableCandidate[] =>
{
  return candidates.toSorted((left, right) =>
  {
    return countAwaitedVersions(knownGraphs, left) - countAwaitedVersions(knownGraphs, right);
  });
};

const listDependencyNames = (candidates: CheckableCandidate[]): PackageName[] =>
{
  return candidates.flatMap((candidate) => listPackageNames(candidate.version.dependencies));
};

// The walk over the waits matters only for a version under check that they lead back to. None of its graphs can hold a
// name that no dependency reaches, so the names rule that out without the searches a long chain of waits would need.
const canLeadBackToPackage = async (params: {
  context: ResolutionContext;
  awaitedCandidates: CheckableCandidate[];
  checkedName: PackageName;
}): Promise<boolean> =>
{
  // Grows while the loop runs, which also visits what is added meanwhile.
  const reachedNames = new Set(listDependencyNames(params.awaitedCandidates));

  for (const name of reachedNames)
  {
    if (name === params.checkedName)
    {
      return true;
    }

    const candidates = await loadCheckableCandidates({ ...params.context, passedOverKeys: new Set() }, name);

    for (const dependencyName of listDependencyNames(candidates))
    {
      reachedNames.add(dependencyName);
    }
  }

  return false;
};

// The keys of every version the waits lead to, or null when the check of one of them runs or can start.
const findStuckVersionKeys = async (
  context: ResolutionContext,
  awaitedCandidates: CheckableCandidate[],
): Promise<Set<string> | null> =>
{
  const stuckKeys = new Set<string>();
  let openCandidates = sortLeastAwaitingFirst(context.expectedGraphs, awaitedCandidates);

  for (let candidate = openCandidates.shift(); candidate !== undefined; candidate = openCandidates.shift())
  {
    const key = formatVersionKey(candidate.name, candidate.version.version);

    if (stuckKeys.has(key))
    {
      continue;
    }

    if (candidate.checkFacts.pendingCheck?.kind === 'running')
    {
      return null;
    }

    const expected = await findExpectedGraphOnce(
      { ...context, expectedGraphs: new Map(), passedOverKeys: new Set() },
      { name: candidate.name, version: candidate.version.version, dependencies: candidate.version.dependencies },
    );

    if (expected?.awaitedCandidates.length === 0)
    {
      return null;
    }

    stuckKeys.add(key);
    openCandidates = sortLeastAwaitingFirst(context.expectedGraphs, [
      ...openCandidates,
      ...(expected?.awaitedCandidates ?? []),
    ]);
  }

  return stuckKeys;
};

const resolveBelow = async (
  context: ResolutionContext,
  dependent: DependentVersion,
): Promise<PlatformCheckResolution> =>
{
  const expected = await findExpectedGraphOnce(context, dependent);

  if (expected === null)
  {
    return await resolveWithoutExpectedGraph(context, dependent);
  }

  if (expected.awaitedCandidates.length === 0)
  {
    return { kind: 'resolved', dependencies: expected.dependencies };
  }

  const canLeadBack = await canLeadBackToPackage({
    context: context,
    awaitedCandidates: expected.awaitedCandidates,
    checkedName: dependent.name,
  });

  if (!canLeadBack)
  {
    return buildWaiting(expected);
  }

  const stuckKeys = await findStuckVersionKeys(context, expected.awaitedCandidates);

  // What a version is expected with depends on which version is under check, so in a circle each check can wait for
  // another, and nothing would start. A version of the circle passes over the others, which may pay its check twice;
  // one above the circle waits, because the circle gets through without it.
  if (stuckKeys?.has(formatVersionKey(dependent.name, dependent.version)) === true)
  {
    const resolution = await resolveBelow({
      ...context,
      expectedGraphs: new Map(),
      passedOverKeys: context.passedOverKeys.union(stuckKeys),
    }, dependent);

    if (resolution.kind === 'resolved')
    {
      return resolution;
    }
  }

  return buildWaiting(expected);
};

// Which versions below it the check of a version uses, asked when the check starts.
export const resolveCheckDependencies = async (params: {
  name: PackageName;
  version: Version;
  dependencies: Record<PackageName, Range>;
  // Every version of the package with the facts of the compiler of this check, an empty list for a package the registry
  // does not hold. It throws when it cannot read.
  loadVersions: (name: PackageName) => Promise<CheckedVersionFacts[]>;
}): Promise<PlatformCheckResolution> =>
{
  const context: ResolutionContext = {
    loadVersionsOnce: memoizeLoad(params.loadVersions),
    expectedGraphs: new Map(),
    passedOverKeys: new Set(),
    budget: { versionTriesLeft: PLATFORM_CHECK_VERSION_TRY_MAX_COUNT },
    knownPackageVersions: new Map(),
  };

  try
  {
    return await resolveBelow(context, {
      name: params.name,
      version: params.version,
      dependencies: params.dependencies,
    });
  }
  catch (error)
  {
    if (error instanceof SearchGaveUpError)
    {
      return { kind: 'gave-up' };
    }

    throw error;
  }
};

/** @deprecated Replaced by resolveCheckDependencies, whose caller picks the facts of its compiler. */
export const resolvePlatformCheck = (params: {
  name: PackageName;
  version: Version;
  dependencies: Record<PackageName, Range>;
  rattle: RattleRevision;
  loadVersions: (name: PackageName) => Promise<VersionFacts[]>;
}): Promise<PlatformCheckResolution> =>
{
  return resolveCheckDependencies({
    name: params.name,
    version: params.version,
    dependencies: params.dependencies,
    loadVersions: async (name) =>
    {
      const versions = await params.loadVersions(name);

      return versions.map((version) =>
      {
        return { ...version, checkFacts: version.platformChecks[params.rattle] ?? null };
      });
    },
  });
};
