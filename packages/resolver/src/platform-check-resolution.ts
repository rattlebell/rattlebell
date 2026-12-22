import type { BellErrorCode } from '@rattlebell/contract/errors';
import type { ResolvableVersionCandidate } from '@rattlebell/contract/index-document';
import type { PackageName } from '@rattlebell/contract/names';
import type { DependencyCombination } from '@rattlebell/contract/platform-checks';
import type { RattleRevision } from '@rattlebell/contract/toolchains';
import type { Range, Version } from '@rattlebell/contract/versions';

import type { SearchCandidate, SearchConflictCause, SearchOutcome } from './search.ts';

import { isVersionResolvable } from '@rattlebell/contract/index-document';
import { listSortedPackageEntries } from '@rattlebell/contract/names';
import { sortVersionsNewestFirst } from '@rattlebell/contract/versions';

import { memoizeLoad } from './memoize-load.ts';
import { buildUnresolvableReason, findContradictingName, searchDependencies } from './search.ts';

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

// What the platform says of a version under one toolchain. The registry has to show an acceptance together with the
// further checks it queues for the versions above: in between, a check would build with a combination that one replaces.
export type PlatformCheckFacts = {
  // Empty while the platform has accepted the version with none.
  acceptedCombinations: DependencyCombination[];
  // null when no check is to come.
  pendingCheck: PendingCheck | null;
};

export type VersionFacts = ResolvableVersionCandidate & {
  dependencies: Record<PackageName, Range>;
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

export type PlatformCheckResolution =
  | PlatformCheckResolutionResolved
  | PlatformCheckResolutionWaiting
  | PlatformCheckResolutionUnresolvable;

type CheckableCandidate = SearchCandidate & {
  checkFacts: PlatformCheckFacts;
};

// The newest graph below a version once the pending checks in it are accepted, so the one its next check builds with.
type ExpectedGraph = {
  dependencies: DependencyCombination;
  awaitedVersions: AwaitedVersion[];
};

type DependentVersion = {
  name: PackageName;
  version: Version;
  dependencies: Record<PackageName, Range>;
};

type ResolutionContext = {
  rattle: RattleRevision;
  loadVersionsOnce: (name: PackageName) => Promise<VersionFacts[]>;
  // By name and version; null for a version no graph stands below.
  expectedGraphs: Map<string, ExpectedGraph | null>;
};

const listResolvableVersions = (versions: VersionFacts[]): VersionFacts[] =>
{
  return sortVersionsNewestFirst(versions.filter(isVersionResolvable));
};

const searchBelow = async <TCandidate extends SearchCandidate>(
  dependent: DependentVersion,
  loadCandidates: (name: PackageName) => Promise<TCandidate[]>,
): Promise<SearchOutcome<TCandidate, never>> =>
{
  return await searchDependencies<TCandidate, never>({
    fixedNames: new Set([dependent.name]),
    overrides: {},
    requirements: listSortedPackageEntries(dependent.dependencies).map(([name, range]) =>
    {
      return { name: name, declaredRange: range, requester: { kind: 'root', name: dependent.name } };
    }),
    decidedFirst: new Set(),
    loadCandidates: async (name) =>
    {
      return { success: true, value: await loadCandidates(name) };
    },
  });
};

const isVersionAwaited = (
  candidate: CheckableCandidate,
  decisions: Map<PackageName, CheckableCandidate>,
): boolean =>
{
  const isAcceptedInGraph = candidate.checkFacts.acceptedCombinations.some((combination) =>
  {
    return findContradictingName(combination, decisions) === null;
  });

  return candidate.checkFacts.pendingCheck !== null && !isAcceptedInGraph;
};

const buildExpectedGraph = (decisions: Map<PackageName, CheckableCandidate>): ExpectedGraph =>
{
  const entries = listSortedPackageEntries(Object.fromEntries(decisions));

  return {
    dependencies: Object.fromEntries(entries.map(([name, candidate]) => [name, candidate.version.version])),
    awaitedVersions: entries
      .filter(([, candidate]) => isVersionAwaited(candidate, decisions))
      .map(([name, candidate]) =>
      {
        return { name: name, version: candidate.version.version };
      }),
  };
};

const findExpectedGraph = async (
  context: ResolutionContext,
  dependent: DependentVersion,
): Promise<ExpectedGraph | null> =>
{
  const outcome = await searchBelow(dependent, (name) => loadCheckableCandidates(context, name));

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
  const key = `${dependent.name}@${dependent.version}`;
  const known = context.expectedGraphs.get(key);

  if (known !== undefined)
  {
    return known;
  }

  // Ends the recursion where packages depend on each other crosswise: a version met again further down counts without
  // its expected graph. No answer names a wrong graph by it, but a wait can be missed, which pays one check twice, and
  // in rare sets two checks wait for each other.
  context.expectedGraphs.set(key, null);

  const expected = await findExpectedGraph(context, dependent);

  context.expectedGraphs.set(key, expected);

  return expected;
};

// Every combination the version is accepted with, or will be once the checks to come are through.
const loadExpectedCombinations = async (params: {
  context: ResolutionContext;
  name: PackageName;
  version: VersionFacts;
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
  if (expected !== null && (params.checkFacts.pendingCheck !== null || expected.awaitedVersions.length > 0))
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
    const checkFacts = version.platformChecks[context.rattle];

    if (checkFacts === undefined || (checkFacts.acceptedCombinations.length === 0 && checkFacts.pendingCheck === null))
    {
      return [];
    }

    return [{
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
  if (cause.kind === 'name-taken')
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

// Tells the graph only acceptances are missing for from the one no acceptance can mend.
const resolveWithoutExpectedGraph = async (
  context: ResolutionContext,
  dependent: DependentVersion,
): Promise<PlatformCheckResolution> =>
{
  const outcome = await searchBelow(dependent, async (name) =>
  {
    return listResolvableVersions(await context.loadVersionsOnce(name)).map((version) =>
    {
      return { version: version, loadCombinations: null };
    });
  });

  switch (outcome.kind)
  {
    case 'resolved':
      return { kind: 'waiting', waitsFor: [] };
    case 'conflict':
      return { kind: 'unresolvable', code: await loadUnresolvableCode(context, outcome.cause) };
    case 'aborted':
      return outcome.error;
  }
};

// Which versions below it the check of a version builds with, asked when the check starts.
export const resolvePlatformCheck = async (params: {
  name: PackageName;
  version: Version;
  dependencies: Record<PackageName, Range>;
  rattle: RattleRevision;
  // Every version of the package, an empty list for a package the registry does not hold. It throws when it cannot read.
  loadVersions: (name: PackageName) => Promise<VersionFacts[]>;
}): Promise<PlatformCheckResolution> =>
{
  const context: ResolutionContext = {
    rattle: params.rattle,
    loadVersionsOnce: memoizeLoad(params.loadVersions),
    expectedGraphs: new Map(),
  };
  const dependent: DependentVersion = {
    name: params.name,
    version: params.version,
    dependencies: params.dependencies,
  };
  const expected = await findExpectedGraphOnce(context, dependent);

  if (expected === null)
  {
    return await resolveWithoutExpectedGraph(context, dependent);
  }

  if (expected.awaitedVersions.length > 0)
  {
    return { kind: 'waiting', waitsFor: expected.awaitedVersions };
  }

  return { kind: 'resolved', dependencies: expected.dependencies };
};
