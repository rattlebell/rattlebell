import type { DependencyCombination } from '@rattlebell/contract/checks';
import type { CompilerIdentity } from '@rattlebell/contract/compilers';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { LockedPackage, LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { Overrides, ProjectManifest } from '@rattlebell/contract/manifest';
import type { PackageAtVersion, PackageName } from '@rattlebell/contract/names';
import type { PackageDocument, PackageVersion } from '@rattlebell/contract/package-document';
import type { Range, Version } from '@rattlebell/contract/versions';
import type {
  DeclaredRequirement,
  MissingCombination,
  RangeRequirement,
  Requester,
  SearchBudget,
  SearchCandidate,
  SearchConflictCauses,
  SearchOutcome,
  SearchOutcomeResolved,
  SearchRejection,
} from '@rattlebell/resolver/search';
import type {
  CandidateContext,
  CandidateRefusal,
  RefusedVersion,
  SearchRoot,
  VersionRefusalTooYoung,
  YoungVersion,
  YoungVersionRule,
  YoungVersions,
  YoungVersionSearchRule,
} from '@rattlebell/resolver/version-refusals';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { findLockedRegistryPackage } from '@rattlebell/contract/lockfile';
import { getDirectDependencies } from '@rattlebell/contract/manifest';
import {
  findOwnEntry,
  listPackageEntries,
  listSortedPackageEntries,
  listSortedPackageNames,
} from '@rattlebell/contract/names';
import { listCountingCombinations } from '@rattlebell/contract/package-document';
import {
  anyVersionRange,
  buildExactRange,
  compareVersions,
  isVersionSatisfying,
  rangeSchema,
  sortVersionsNewestFirst,
} from '@rattlebell/contract/versions';
import { memoizeLoad } from '@rattlebell/resolver/memoize-load';
import { getPlatformTierRank, orderCandidates } from '@rattlebell/resolver/range-judgment';
import { listVersionsSatisfyingAll, searchDependencies, VERSION_TRY_MAX_COUNT } from '@rattlebell/resolver/search';
import {
  buildReleaseAgeExclusions,
  findAcceptanceRefusal,
  findCandidateRefusal,
  findPlatformRefusal,
  isVersionWaived,
  listCandidateVersions,
  listPublishedVersions,
} from '@rattlebell/resolver/version-refusals';

import type { ReadAhead } from './read-ahead.ts';
import type { ConflictContext, ProjectRangeChange, RangeChange, RangeChangeRegistry } from './resolution-errors.ts';

import { collectReachableNames } from '../lib/locked-packages.ts';
import { loadDocuments } from './load-documents.ts';
import { createReadAhead } from './read-ahead.ts';
import {
  buildCombinationConflictError,
  buildResolutionGaveUpError,
  buildRootNameConflictError,
  findIntegrityMismatchError,
  listCombinationCauses,
  listHolderCombinations,
  loadRangeOnlyConflictError,
} from './resolution-errors.ts';

export type LoadDocument = (name: PackageName) => Promise<BellResult<PackageDocument>>;

export type PassedOverVersion = RefusedVersion<CandidateRefusal | MissingCombination>;

// A decided name with the versions of its final ranges that a refusal kept from the version it took: the newer ones,
// and the locked one it moved off.
export type PassedOverPackage = {
  name: PackageName;
  version: Version;
  // Newest first.
  passedOver: PassedOverVersion[];
};

export type Resolution = {
  // Without the toolchain, which the caller settled before.
  lockfile: LockfileFormat2;
  // Every range on a package of the graph.
  requirements: RangeRequirement[];
  // By name; a name that passed over no version stands not in it.
  passedOver: PassedOverPackage[];
  // null when the minimum release age kept no newer proved version out, or when no graph with one was found.
  releaseAgeHold: ReleaseAgeHold | null;
};

// What the project would take newly without its minimum release age.
export type ReleaseAgeHold = {
  // The proved versions above the ones it took, by name, never empty.
  versions: PackageAtVersion[];
  // What that graph holds that is too young, so an exclusion of each name lets it stand.
  youngVersions: YoungVersions;
  // The names of versions that bell add --allow-young moves off their locks when one call names all of them.
  namesNeedingYoungVersion: Set<PackageName>;
};

// A path dependency of the root, or of another path dependency.
export type LocalPackage = {
  manifest: ProjectManifest;
  // Its folder relative to the folder of the project, as the lockfile holds it.
  path: string;
};

export type ResolutionInputs = {
  root: ProjectManifest;
  // The one the project locks for its pin; null for a project without a pin.
  compiler: CompilerIdentity | null;
  // The path dependencies of the root and of each other, by crate name.
  locals: Record<PackageName, LocalPackage>;
  loadDocument: LoadDocument;
  // Only for online installs. Offline diagnostics count exactly the documents the search asked for.
  readAhead?: boolean;
  now: Date;
  young: YoungVersionRule;
  // The lockfile of the project, whose versions stand while they still satisfy the manifests.
  locked: LockfileFormat2 | null;
  // The names an update releases from their locked versions; their locked integrity is still checked.
  released: Set<PackageName>;
  // The value of --registry a call the errors suggest needs, null for none.
  registry: string | null;
};

type ReleaseAgeLift = {
  decisions: Map<PackageName, Decision>;
  youngVersions: YoungVersions;
};

// What lets the newest versions of the released names stand in spite of the minimum release age.
export type NeededReleaseAgeExclusions = {
  // Those minimumReleaseAgeExclude still lacks.
  entries: SearchRoot['minimumReleaseAgeExclude'];
  // The released names that need a young version, their own or one below them, also where an entry admits it already.
  releasedNames: Set<PackageName>;
};

type FixedPathPackage = {
  local: LocalPackage;
  // The first package of the walk that depends on it by path.
  requester: Requester;
};

// The root and the path dependencies it reaches: the packages that hold no choice of version.
type FixedGraph = {
  paths: Map<PackageName, FixedPathPackage>;
  requirements: DeclaredRequirement[];
};

// A candidate of the search, and once it is decided the version of its name.
type Decision = {
  document: PackageDocument;
  version: PackageVersion;
  // null for a version its entry in the root lifts, which the ranges alone bind.
  loadCombinations: SearchCandidate['loadCombinations'];
};

type VersionSearchResolved = {
  kind: 'resolved';
  decisions: Map<PackageName, Decision>;
  // Every range on a package of the graph.
  requirements: RangeRequirement[];
  // By name; a name that passed over no version stands not in it.
  passedOver: PassedOverPackage[];
};

type VersionSearchConflict = Extract<SearchOutcome<Decision, BellError>, { kind: 'conflict'; }>;

// It aborts where loadDocument failed.
type VersionSearch =
  | VersionSearchResolved
  | Exclude<SearchOutcome<Decision, BellError>, { kind: 'resolved'; }>;

export type PublishedVersionSearchResolved = VersionSearchResolved & {
  // By name, what the default minimum release age holds back, also where the context takes it.
  youngVersions: YoungVersion[];
};

type PublishedVersionSearchConflict = VersionSearchConflict & {
  // What the minimum release age holds back of a graph that stands without it; null when the search found none.
  youngVersions: YoungVersions | null;
};

type PublishedVersionSearch =
  | PublishedVersionSearchResolved
  | PublishedVersionSearchConflict
  | Exclude<VersionSearch, { kind: 'resolved' | 'conflict'; }>;

type SearchContext = Omit<ConflictContext, 'registry'> & {
  // The names no version of the registry may take: the project and its path dependencies.
  fixedNames: Set<PackageName>;
  released: Set<PackageName>;
  requirements: DeclaredRequirement[];
  loadDocument: LoadDocument;
  startDocuments?: ReadAhead<PackageName, BellResult<PackageDocument>>['start'];
  // Counted down by every search made from this context, beside the bound each search has of its own.
  budget: SearchBudget;
};

// Of a search for a project, whose conflicts become errors here.
type ProjectSearchContext = SearchContext & Pick<ConflictContext, 'registry'>;

type ExclusionSearchFound = {
  kind: 'found';
  needed: NeededReleaseAgeExclusions;
};

type ExclusionSearchUnresolved = {
  kind: 'unresolved';
  // The one of the search that ended so.
  context: ProjectSearchContext;
  outcome: Exclude<SearchOutcome<Decision, BellError>, { kind: 'resolved'; }>;
};

type ExclusionSearch = ExclusionSearchFound | ExclusionSearchUnresolved;

// A search of its own, so what it reads and spends changes no text about another one.
const buildSearchContext = <TContext extends Omit<SearchContext, 'searchedDocuments' | 'budget'>>(
  params: TContext,
): TContext & Pick<SearchContext, 'searchedDocuments' | 'budget'> =>
{
  return {
    ...params,
    searchedDocuments: new Map(),
    budget: { versionTriesLeft: VERSION_TRY_MAX_COUNT },
  };
};

const buildFixedGraph = (params: {
  root: ProjectManifest;
  locals: Record<PackageName, LocalPackage>;
}): BellResult<FixedGraph> =>
{
  const paths = new Map<PackageName, FixedPathPackage>();
  const requirements: DeclaredRequirement[] = [];
  const walk: { requester: Requester; manifest: ProjectManifest; }[] = [
    { requester: { kind: 'root', name: params.root.name }, manifest: params.root },
  ];

  for (const visit of walk)
  {
    for (const [name, dependency] of listSortedPackageEntries(getDirectDependencies(visit.manifest)))
    {
      if (name === params.root.name)
      {
        return { success: false, error: buildRootNameConflictError({ name: name, requester: visit.requester }) };
      }

      if (typeof dependency === 'string')
      {
        requirements.push({ name: name, declaredRange: dependency, requester: visit.requester });

        continue;
      }

      if (paths.has(name))
      {
        continue;
      }

      const local = findOwnEntry(params.locals, name);

      if (local === null)
      {
        throw new Error(`The locals of resolveDependencies lack the path dependency ${name}.`);
      }

      paths.set(name, { local: local, requester: visit.requester });
      walk.push({ requester: { kind: 'path', name: name }, manifest: local.manifest });
    }
  }

  return { success: true, value: { paths: paths, requirements: requirements } };
};

// Every version of the package that is a candidate, in the order the search tries them.
const loadCandidates = async (context: SearchContext, name: PackageName): Promise<BellResult<Decision[]>> =>
{
  const loaded = await context.loadDocument(name);

  if (!loaded.success)
  {
    return loaded;
  }

  const document = loaded.value;

  context.searchedDocuments.set(name, document);

  const lockedPackage = findLockedRegistryPackage(context.locked, name);
  const integrityError = findIntegrityMismatchError({ name: name, document: document, lockedPackage: lockedPackage });

  if (integrityError !== null)
  {
    return { success: false, error: integrityError };
  }

  const lockedVersion = lockedPackage?.version ?? null;
  const candidates = orderCandidates({
    candidates: listCandidateVersions({ context: context, name: name, document: document }),
    keptLockedVersion: context.released.has(name) ? null : lockedVersion,
    compiler: context.compiler,
  });

  // While another direct dependency is still loading, start the children every candidate here requires.
  // A candidate that wins a tie or loses one cannot change this list.
  if (context.startDocuments !== undefined && candidates[0] !== undefined)
  {
    const children = listSortedPackageNames(candidates[0].dependencies).filter((child) =>
    {
      return candidates.every((candidate) => findOwnEntry(candidate.dependencies, child) !== null);
    });
    context.startDocuments(children);
  }

  return {
    success: true,
    value: candidates.map((version): Decision =>
    {
      const waived = isVersionWaived({
        root: context.root,
        compiler: context.compiler,
        name: name,
        version: version,
      });

      return {
        document: document,
        version: version,
        loadCombinations: waived ? null : () => Promise.resolve(listCountingCombinations(version, context.compiler)),
      };
    }),
  };
};

// What a search makes of the candidates of a name before it tries them.
type ArrangeCandidates = (candidates: Decision[], name: PackageName) => Decision[];

const keepCandidates: ArrangeCandidates = (candidates) =>
{
  return candidates;
};

// The same candidates, bound by their ranges alone.
const unbindCandidates: ArrangeCandidates = (candidates) =>
{
  return candidates.map((candidate): Decision => ({ ...candidate, loadCombinations: null }));
};

const searchGraph = async (
  context: SearchContext,
  arrangeCandidates: ArrangeCandidates,
): Promise<SearchOutcome<Decision, BellError>> =>
{
  return await searchDependencies({
    fixedNames: context.fixedNames,
    // Only the overrides of the root manifest count; a path dependency's own overrides are never read.
    overrides: context.root.overrides,
    requirements: context.requirements,
    // The newest version of a released name is decided before the locks of other names can bound it.
    decidedFirst: context.released,
    loadCandidates: async (name) =>
    {
      const loaded = await loadCandidates(context, name);

      return loaded.success ? { success: true, value: arrangeCandidates(loaded.value, name) } : loaded;
    },
    budget: context.budget,
  });
};

// An exact range is the narrowest that admits its version, so what stands with it stands with every other range that
// admits it.
const buildExactOverrides = (versions: [PackageName, Version][]): Overrides =>
{
  return Object.fromEntries(versions.map(([name, version]) => [name, buildExactRange(version)]));
};

// The graph of the project with another root and other ranges, null when the search found none, also because it gave up
// or was aborted. It reads documents of its own, so no text about the first search changes.
const loadChangedGraph = async (params: {
  context: SearchContext;
  root: SearchRoot;
  requirements: DeclaredRequirement[];
  arrangeCandidates: ArrangeCandidates;
}): Promise<SearchOutcomeResolved<Decision> | null> =>
{
  const changedContext: SearchContext = {
    ...params.context,
    root: params.root,
    requirements: params.requirements,
    searchedDocuments: new Map(),
  };
  const outcome = await searchGraph(changedContext, params.arrangeCandidates);

  return outcome.kind === 'resolved' ? outcome : null;
};

// The overrides and declared ranges of the project that keep out a version of the accepted graph. An override stands in
// place of a declared range of the same text too, so only its own change helps.
const listProjectChanges = (context: SearchContext, accepted: DependencyCombination): ProjectRangeChange[] =>
{
  return listSortedPackageEntries(accepted).flatMap(([name, version]): ProjectRangeChange[] =>
  {
    const override = findOwnEntry(context.root.overrides, name);

    if (override !== null)
    {
      return isVersionSatisfying(version, override)
        ? []
        : [{ kind: 'override', accepted: { name: name, version: version } }];
    }

    return context.requirements
      .filter((requirement) => requirement.name === name && !isVersionSatisfying(version, requirement.declaredRange))
      .map((requirement): ProjectRangeChange =>
      {
        return { kind: 'declared', requirement: requirement, accepted: { name: name, version: version } };
      });
  });
};

const loadProjectChangedGraph = async (
  context: SearchContext,
  changes: ProjectRangeChange[],
): Promise<SearchOutcomeResolved<Decision> | null> =>
{
  const changedOverrides = changes.flatMap((change): [PackageName, Version][] =>
  {
    return change.kind === 'override' ? [[change.accepted.name, change.accepted.version]] : [];
  });
  const changedRequirements = context.requirements.map((requirement): DeclaredRequirement =>
  {
    const change = changes.find((candidate) =>
    {
      return candidate.kind === 'declared' && candidate.requirement === requirement;
    });

    return change === undefined
      ? requirement
      : { ...requirement, declaredRange: buildExactRange(change.accepted.version) };
  });

  return await loadChangedGraph({
    context: context,
    root: {
      ...context.root,
      overrides: { ...context.root.overrides, ...buildExactOverrides(changedOverrides) },
    },
    requirements: changedRequirements,
    arrangeCandidates: keepCandidates,
  });
};

// The versions of the accepted graph that the ranges of a registry version keep out; an override of the project stands
// in place of such a range.
const listVersionsKeptOut = (params: {
  root: SearchRoot;
  accepted: DependencyCombination;
  version: PackageVersion;
}): RangeChangeRegistry['accepted'] =>
{
  return listSortedPackageEntries(params.version.dependencies).flatMap(([name, range]) =>
  {
    const acceptedVersion = findOwnEntry(params.accepted, name);
    const isInTheWay = acceptedVersion !== null && findOwnEntry(params.root.overrides, name) === null
      && !isVersionSatisfying(acceptedVersion, range);

    return isInTheWay ? [{ name: name, version: acceptedVersion }] : [];
  });
};

// The graph around an accepted one with every range on it lifted. A version whose ranges are in the way stands for the
// other version of its package the fix asks for, so its own combinations do not bind it, and it comes last.
const loadLiftedGraph = async (
  context: SearchContext,
  accepted: DependencyCombination,
): Promise<SearchOutcomeResolved<Decision> | null> =>
{
  return await loadChangedGraph({
    context: context,
    root: {
      ...context.root,
      overrides: { ...context.root.overrides, ...buildExactOverrides(listPackageEntries(accepted)) },
    },
    requirements: context.requirements,
    arrangeCandidates: (candidates, name) =>
    {
      const isInTheWay = (candidate: Decision): boolean =>
      {
        return listVersionsKeptOut({ root: context.root, accepted: accepted, version: candidate.version }).length > 0;
      };

      return [
        ...candidates.filter((candidate) => !isInTheWay(candidate)),
        ...unbindCandidates(candidates.filter(isInTheWay), name),
      ];
    },
  });
};

const listRegistryChanges = (params: {
  root: SearchRoot;
  accepted: DependencyCombination;
  decisions: Map<PackageName, Decision>;
}): RangeChangeRegistry[] =>
{
  return [...params.decisions].flatMap(([name, decision]): RangeChangeRegistry[] =>
  {
    const keptOut = listVersionsKeptOut({
      root: params.root,
      accepted: params.accepted,
      version: decision.version,
    });

    return keptOut.length === 0
      ? []
      : [{
        kind: 'registry',
        requester: { kind: 'registry', name: name, version: decision.version.version },
        accepted: keptOut,
      }];
  });
};

// The fewest changes among the choices searched before the budget of the context ran out that let a graph stand around
// an accepted combination of the holder, each proven by a search; empty when none did. Another version of a registry
// package counts only when changes of the project are not enough.
const loadRangeChanges = async (
  context: ProjectSearchContext,
  holder: MissingCombination['holder'],
): Promise<RangeChange[]> =>
{
  // The holder belongs to the graph, since a registry package can keep its version out as well.
  const choices = listHolderCombinations(context, holder).map((combination) =>
  {
    const accepted: DependencyCombination = { ...combination, [holder.name]: holder.version };

    return { accepted: accepted, projectChanges: listProjectChanges(context, accepted) };
  });
  const projectChoices = choices
    .filter((choice) => choice.projectChanges.length > 0)
    .toSorted((left, right) => left.projectChanges.length - right.projectChanges.length);

  for (const choice of projectChoices)
  {
    if (await loadProjectChangedGraph(context, choice.projectChanges) !== null)
    {
      return choice.projectChanges;
    }
  }

  let fewestChanges: RangeChange[] = [];

  for (const choice of choices)
  {
    const lifted = await loadLiftedGraph(context, choice.accepted);

    if (lifted === null)
    {
      continue;
    }

    const registryChanges = listRegistryChanges({
      root: context.root,
      accepted: choice.accepted,
      decisions: lifted.decisions,
    });

    // Another version of a package of the accepted graph would leave that graph.
    if (registryChanges.some((change) => findOwnEntry(choice.accepted, change.requester.name) !== null))
    {
      continue;
    }

    const changes = [...choice.projectChanges, ...registryChanges];

    if (fewestChanges.length === 0 || changes.length < fewestChanges.length)
    {
      fewestChanges = changes;
    }
  }

  return fewestChanges;
};

// null for a version anything else holds back as well, since waiting for its age alone would not help.
const findReleaseAgeRefusal = (
  context: CandidateContext,
  name: PackageName,
  version: PackageVersion,
): VersionRefusalTooYoung | null =>
{
  const refusal = findCandidateRefusal({ context: context, name: name, version: version });

  return refusal?.kind === 'too-young' ? refusal : null;
};

// The same search without the minimum release age.
const buildAgelessContext = <TContext extends SearchContext>(context: TContext): TContext =>
{
  return buildSearchContext({ ...context, young: { kind: 'take' } });
};

// For a search without the minimum release age: a name of newestFirst takes its newest version, every other one a
// version that is old enough when it can, so what is young in the graph is what it needs.
const buildOldEnoughFirstArrangement = (
  context: SearchContext,
  newestFirst: Set<PackageName>,
): ArrangeCandidates =>
{
  return (candidates, name) =>
  {
    if (newestFirst.has(name))
    {
      return candidates;
    }

    const isYoung = (candidate: Decision): boolean =>
    {
      return findReleaseAgeRefusal(context, name, candidate.version) !== null;
    };

    return [...candidates.filter((candidate) => !isYoung(candidate)), ...candidates.filter(isYoung)];
  };
};

// By name, what the graph holds that is too young for the context: the names whose exclusion lets it stand.
const listYoungDecisions = (context: CandidateContext, decisions: Map<PackageName, Decision>): YoungVersion[] =>
{
  return [...decisions]
    .toSorted((left, right) => compareCodeUnits(left[0], right[0]))
    .flatMap(([name, decision]): YoungVersion[] =>
    {
      const refusal = findReleaseAgeRefusal(context, name, decision.version);

      return refusal === null ? [] : [{
        name: name,
        version: decision.version.version,
        publishedAt: decision.version.publishedAt,
        reason: refusal,
      }];
    });
};

// null when no version is too young or the search found no graph, so whatever ends it leaves the outcome of the
// resolution as it is.
const loadReleaseAgeLift = async (
  context: SearchContext,
  newestFirst: Set<PackageName>,
): Promise<ReleaseAgeLift | null> =>
{
  const hasYoungVersion = [...context.searchedDocuments].some(([name, document]) =>
  {
    return listPublishedVersions(document).some((version) => findReleaseAgeRefusal(context, name, version) !== null);
  });

  if (!hasYoungVersion)
  {
    return null;
  }

  const outcome = await searchGraph(
    buildAgelessContext(context),
    buildOldEnoughFirstArrangement(context, newestFirst),
  );

  if (outcome.kind !== 'resolved')
  {
    return null;
  }

  const [first, ...further] = listYoungDecisions(context, outcome.decisions);

  return first === undefined ? null : { decisions: outcome.decisions, youngVersions: [first, ...further] };
};

// Those of the names with a version in the graph that is too young by its age alone, their own or one below them. An
// entry of minimumReleaseAgeExclude does not count, so none that an earlier call wrote keeps a name at its lock.
const findNamesNeedingYoungVersion = (params: {
  context: CandidateContext;
  decisions: Map<PackageName, Decision>;
  names: PackageName[];
}): Set<PackageName> =>
{
  const youngVersions = listYoungDecisions(
    { ...params.context, root: { ...params.context.root, minimumReleaseAgeExclude: [] } },
    params.decisions,
  );

  return new Set(params.names.filter((name) =>
  {
    const reachedNames = collectReachableNames({
      startNames: [name],
      getNextNames: (reachedName) =>
      {
        return listSortedPackageNames(params.decisions.get(reachedName)?.version.dependencies ?? {});
      },
    });

    return youngVersions.some((young) => reachedNames.has(young.name));
  }));
};

// Only the names that move off their locks count, as a version nobody asked for would else come up in every install.
const loadReleaseAgeHold = async (
  context: SearchContext,
  decisions: Map<PackageName, Decision>,
): Promise<ReleaseAgeHold | null> =>
{
  const moved = [...decisions].filter(([name, decision]) =>
  {
    return findLockedRegistryPackage(context.locked, name)?.version !== decision.version.version;
  });
  const lift = await loadReleaseAgeLift(context, new Set(moved.map(([name]) => name)));

  if (lift === null)
  {
    return null;
  }

  const versions = moved.flatMap(([name, decision]): ReleaseAgeHold['versions'] =>
  {
    const lifted = lift.decisions.get(name)?.version;
    const isTaken = lifted !== undefined && compareVersions(lifted.version, decision.version.version) > 0
      && findAcceptanceRefusal(lifted, context.compiler) === null;

    return isTaken ? [{ name: name, version: lifted.version }] : [];
  });

  return versions.length === 0 ? null : {
    versions: versions.toSorted((left, right) => compareCodeUnits(left.name, right.name)),
    youngVersions: lift.youngVersions,
    namesNeedingYoungVersion: findNamesNeedingYoungVersion({
      context: context,
      decisions: lift.decisions,
      names: versions.map(({ name }) => name),
    }),
  };
};

// A waiver of the combinations helps only where a graph stands without them, so ranges that leave none by themselves
// are the conflict to name.
const loadConflictError = async (
  context: ProjectSearchContext,
  causes: SearchConflictCauses,
): Promise<BellError> =>
{
  const [firstCombinationCause, ...furtherCombinationCauses] = listCombinationCauses(causes);
  const lift = await loadReleaseAgeLift(context, new Set());
  const youngVersions = lift?.youngVersions ?? null;

  // Test the actual project even when an unbound search below found the conflict. One budget for all suggestions,
  // with the original age, compiler, lock and combination rules in force. A failed trial needs no further advice.
  const loadDocument = memoizeLoad<BellResult<PackageDocument>>((name) =>
  {
    const known = context.searchedDocuments.get(name);

    return known === undefined ? context.loadDocument(name) : Promise.resolve({ success: true, value: known });
  });
  const trials = buildSearchContext({ ...context, loadDocument: loadDocument });
  const tryOverride = async (name: PackageName, range: Range): Promise<SearchOutcome<Decision, BellError>['kind']> =>
  {
    const root = { ...context.root, overrides: { ...context.root.overrides, [name]: range } };
    const outcome = await searchGraph({ ...trials, root: root }, keepCandidates);

    return outcome.kind;
  };

  if (firstCombinationCause === undefined)
  {
    return loadRangeOnlyConflictError({
      context: context,
      causes: causes,
      youngVersions: youngVersions,
      tryOverride: tryOverride,
    });
  }

  const unboundContext = buildSearchContext(context);
  const unboundOutcome = await searchGraph(unboundContext, unbindCandidates);

  switch (unboundOutcome.kind)
  {
    case 'conflict':
      return loadRangeOnlyConflictError({
        context: unboundContext,
        causes: unboundOutcome.causes,
        youngVersions: youngVersions,
        tryOverride: tryOverride,
      });
    case 'resolved':
    case 'aborted':
    case 'gave-up':
    {
      // One budget for all of them, because the registry sets how many combinations there are to search around.
      const changesContext: ProjectSearchContext = { ...context, budget: { versionTriesLeft: VERSION_TRY_MAX_COUNT } };

      return buildCombinationConflictError({
        context: context,
        combinationCauses: [firstCombinationCause, ...furtherCombinationCauses],
        causes: causes,
        rangeChanges: await loadRangeChanges(changesContext, firstCombinationCause.missing.holder),
        youngVersions: youngVersions,
        hasWaiverSearchGivenUp: unboundOutcome.kind === 'gave-up',
      });
    }
  }
};

const loadUnresolvedError = async (
  context: ProjectSearchContext,
  outcome: Exclude<SearchOutcome<Decision, BellError>, { kind: 'resolved'; }>,
): Promise<BellError> =>
{
  switch (outcome.kind)
  {
    case 'aborted':
      return outcome.error;
    case 'conflict':
      return await loadConflictError(context, outcome.causes);
    case 'gave-up':
      return buildResolutionGaveUpError(outcome.conflictingNames);
  }
};

// By version, why the search gave a version up for the graphs the platform accepted; one that fell by ranges alone
// stands not in it. A holder the final graph still holds explains the version best, since the user finds it there.
const listCombinationRefusals = (params: {
  name: PackageName;
  decisions: Map<PackageName, Decision>;
  rejections: SearchRejection[];
}): Map<Version, MissingCombination> =>
{
  const refusals = new Map<Version, MissingCombination>();

  for (const rejection of params.rejections)
  {
    const missing = rejection.causes.flatMap((cause) => cause.kind === 'combination-missing' ? [cause.missing] : []);
    const chosen = missing.find(({ holder }) =>
    {
      const isRejected = holder.name === params.name && holder.version === rejection.version;

      return isRejected || params.decisions.get(holder.name)?.version.version === holder.version;
    }) ?? missing[0];

    if (chosen !== undefined)
    {
      refusals.set(rejection.version, chosen);
    }
  }

  return refusals;
};

// The locked version of the final ranges that a refusal moved the decision off, judged with its lock as the search
// judged it, so a state the entry of a waived name lifts lists none for it. A locked version above the decision stands
// among the newer versions already.
const findPassedOverLockedVersion = (params: {
  context: SearchContext;
  name: PackageName;
  decision: Decision;
  satisfying: PackageVersion[];
  combinationRefusals: Map<Version, MissingCombination>;
}): PassedOverVersion | null =>
{
  const lockedVersion = findLockedRegistryPackage(params.context.locked, params.name)?.version ?? null;
  const locked = params.satisfying.find((version) => version.version === lockedVersion);

  if (locked === undefined || compareVersions(locked.version, params.decision.version.version) >= 0)
  {
    return null;
  }

  const refusal = params.combinationRefusals.get(locked.version) ?? findCandidateRefusal({
    context: params.context,
    name: params.name,
    version: locked,
  });

  return refusal === null ? null : { version: locked.version, reason: refusal };
};

// The newer versions are judged without the lock, so one that only the lock or a conflict of ranges kept out is missing.
const listPassedOverVersions = (params: {
  context: SearchContext;
  name: PackageName;
  decision: Decision;
  requirements: RangeRequirement[];
  combinationRefusals: Map<Version, MissingCombination>;
}): PassedOverVersion[] =>
{
  const takenTier = getPlatformTierRank(params.decision.version, params.context.compiler);
  const satisfying = listVersionsSatisfyingAll(
    listPublishedVersions(params.decision.document),
    params.requirements,
  );
  const newerVersions = sortVersionsNewestFirst(satisfying.filter((version) =>
  {
    return compareVersions(version.version, params.decision.version.version) > 0;
  }));
  const passedOverLocked = findPassedOverLockedVersion({
    context: params.context,
    name: params.name,
    decision: params.decision,
    satisfying: satisfying,
    combinationRefusals: params.combinationRefusals,
  });
  const passedOverNewer = newerVersions.flatMap((version): PassedOverVersion[] =>
  {
    const refusal = params.combinationRefusals.get(version.version) ?? findCandidateRefusal({
      context: { ...params.context, locked: null },
      name: params.name,
      version: version,
    });

    if (refusal !== null)
    {
      return [{ version: version.version, reason: refusal }];
    }

    const platformRefusal = findPlatformRefusal(version, params.context.compiler);

    if (platformRefusal !== null && getPlatformTierRank(version, params.context.compiler) > takenTier)
    {
      return [{ version: version.version, reason: platformRefusal }];
    }

    return [];
  });

  return passedOverLocked === null ? passedOverNewer : [...passedOverNewer, passedOverLocked];
};

const listPassedOverPackages = (params: {
  context: SearchContext;
  decisions: Map<PackageName, Decision>;
  requirements: RangeRequirement[];
  rejections: Map<PackageName, SearchRejection[]>;
}): PassedOverPackage[] =>
{
  const decisions = [...params.decisions].toSorted((left, right) => compareCodeUnits(left[0], right[0]));

  return decisions.flatMap(([name, decision]): PassedOverPackage[] =>
  {
    const passedOver = listPassedOverVersions({
      context: params.context,
      name: name,
      decision: decision,
      requirements: params.requirements.filter((requirement) => requirement.name === name),
      combinationRefusals: listCombinationRefusals({
        name: name,
        decisions: params.decisions,
        rejections: params.rejections.get(name) ?? [],
      }),
    });

    return passedOver.length === 0 ? [] : [{ name: name, version: decision.version.version, passedOver: passedOver }];
  });
};

const buildResolvedLockfile = (params: {
  root: ProjectManifest;
  fixed: FixedGraph;
  decisions: Map<PackageName, Decision>;
}): LockfileFormat2 =>
{
  const pathEntries = [...params.fixed.paths].map(([name, path]): [PackageName, LockedPackage] =>
  {
    return [name, {
      source: 'path',
      path: path.local.path,
      dependencies: listSortedPackageNames(getDirectDependencies(path.local.manifest)),
    }];
  });
  const registryEntries = [...params.decisions].map(([name, decision]): [PackageName, LockedPackage] =>
  {
    return [name, {
      source: 'registry',
      version: decision.version.version,
      integrity: decision.version.integrity,
      dependencies: listSortedPackageNames(decision.version.dependencies),
    }];
  });
  const entries = [...pathEntries, ...registryEntries].toSorted((left, right) => compareCodeUnits(left[0], right[0]));
  const lockfile: LockfileFormat2 = { formatVersion: 2, packages: Object.fromEntries(entries) };

  // Only a root with overrides records them, so the lockfile a project without them has on disk equals its resolution.
  if (Object.keys(params.root.overrides).length > 0)
  {
    lockfile.overrides = params.root.overrides;
  }

  return lockfile;
};

const searchReadingAhead = async (context: SearchContext): Promise<SearchOutcome<Decision, BellError>> =>
{
  const reader = createReadAhead({
    load: context.loadDocument,
    getKey: (name: PackageName) => name,
    knownKeys: context.fixedNames,
  });
  const direct = new Set(context.requirements.map((requirement) => requirement.name));

  if (context.locked !== null)
  {
    // The search starts the direct reads itself. Follow only the locks it can still reach, stopping at path
    // dependencies and at names the update releases. Each path dependency already gave its own requirements.
    const reached = collectReachableNames({
      startNames: [...direct],
      getNextNames: (name) =>
      {
        if (context.fixedNames.has(name) || context.released.has(name))
        {
          return [];
        }

        return findLockedRegistryPackage(context.locked, name)?.dependencies ?? [];
      },
    });
    reader.start([...reached.keys()].filter((name) =>
    {
      return !direct.has(name) && findLockedRegistryPackage(context.locked, name) !== null;
    }));
  }

  try
  {
    return await searchGraph(
      { ...context, loadDocument: reader.load, startDocuments: reader.start },
      keepCandidates,
    );
  }
  finally
  {
    await reader.finish();
  }
};

const searchVersions = async (context: SearchContext, readAhead = false): Promise<VersionSearch> =>
{
  const outcome = readAhead ? await searchReadingAhead(context) : await searchGraph(context, keepCandidates);

  if (outcome.kind !== 'resolved')
  {
    return outcome;
  }

  return {
    kind: 'resolved',
    decisions: outcome.decisions,
    requirements: outcome.requirements,
    passedOver: listPassedOverPackages({
      context: context,
      decisions: outcome.decisions,
      requirements: outcome.requirements,
      rejections: outcome.rejections,
    }),
  };
};

// The versions an install into an empty project would take for the one requirement.
export const searchPublishedVersions = async (params: {
  context: CandidateContext;
  name: PackageName;
  range: Range;
  loadDocument: LoadDocument;
}): Promise<PublishedVersionSearch> =>
{
  const requirement: DeclaredRequirement = {
    name: params.name,
    declaredRange: params.range,
    // No project asks for the package, so it stands as its own requester.
    requester: { kind: 'root', name: params.name },
  };

  const context = buildSearchContext({
    ...params.context,
    released: new Set(),
    fixedNames: new Set(),
    fixedPaths: new Map(),
    requirements: [requirement],
    loadDocument: params.loadDocument,
  });
  const search = await searchVersions(context);

  switch (search.kind)
  {
    case 'resolved':
    {
      const agedContext: CandidateContext = { ...params.context, young: { kind: 'wait' }, ageMetVersions: {} };

      return { ...search, youngVersions: listYoungDecisions(agedContext, search.decisions) };
    }
    case 'conflict':
    {
      const lift = await loadReleaseAgeLift(context, new Set());

      return { ...search, youngVersions: lift?.youngVersions ?? null };
    }
    case 'aborted':
    case 'gave-up':
      return search;
  }
};

const buildProjectContext = (params: ResolutionInputs, fixed: FixedGraph): ProjectSearchContext =>
{
  return buildSearchContext({
    root: params.root,
    compiler: params.compiler,
    now: params.now,
    young: params.young,
    yanked: 'refuse',
    ageMetVersions: {},
    yankLiftedVersions: {},
    locked: params.locked,
    released: params.released,
    fixedNames: new Set([params.root.name, ...fixed.paths.keys()]),
    fixedPaths: fixed.paths,
    requirements: fixed.requirements,
    loadDocument: params.loadDocument,
    registry: params.registry,
  });
};

const searchExclusions = async (
  // Which keeps to the minimum release age.
  context: ProjectSearchContext,
  // Counted down by each of its searches.
  budget: SearchBudget,
): Promise<ExclusionSearch> =>
{
  const agelessContext: ProjectSearchContext = { ...buildAgelessContext(context), budget: budget };
  const outcome = await searchGraph(agelessContext, buildOldEnoughFirstArrangement(context, context.released));

  switch (outcome.kind)
  {
    case 'resolved':
    {
      const releasedNames = findNamesNeedingYoungVersion({
        context: context,
        decisions: outcome.decisions,
        names: [...context.released],
      });

      // A name that stays at its lock can spare a package beside it the young version, so the graph is searched anew.
      if (releasedNames.size < context.released.size)
      {
        return await searchExclusions({ ...context, released: releasedNames }, budget);
      }

      return {
        kind: 'found',
        needed: {
          entries: buildReleaseAgeExclusions(
            listYoungDecisions(context, outcome.decisions).map((young) => young.name),
          ),
          releasedNames: releasedNames,
        },
      };
    }
    case 'aborted':
    case 'conflict':
    case 'gave-up':
      return { kind: 'unresolved', context: agelessContext, outcome: outcome };
  }
};

// Its error speaks of no wait, since no graph stands without the minimum release age either, and the calls it suggests
// keep --allow-young.
export const loadNeededReleaseAgeExclusions = async (
  params: Omit<ResolutionInputs, 'young'>,
): Promise<BellResult<NeededReleaseAgeExclusions>> =>
{
  const fixed = buildFixedGraph({ root: params.root, locals: params.locals });

  if (!fixed.success)
  {
    return fixed;
  }

  const search = await searchExclusions(
    buildProjectContext({ ...params, young: { kind: 'wait' } }, fixed.value),
    // So each search has the bound of its own alone.
    { versionTriesLeft: Number.POSITIVE_INFINITY },
  );

  switch (search.kind)
  {
    case 'found':
      return { success: true, value: search.needed };
    case 'unresolved':
      return { success: false, error: await loadUnresolvedError(search.context, search.outcome) };
  }
};

// The answer of loadNeededReleaseAgeExclusions within a budget of the caller; null where that one fails or the budget
// runs out, since the searches that explain a failure would run beside the budget.
export const searchNeededReleaseAgeExclusions = async (
  params: Omit<ResolutionInputs, 'young'> & { budget: SearchBudget; },
): Promise<NeededReleaseAgeExclusions | null> =>
{
  const fixed = buildFixedGraph({ root: params.root, locals: params.locals });

  if (!fixed.success)
  {
    return null;
  }

  const search = await searchExclusions(
    buildProjectContext({ ...params, young: { kind: 'wait' } }, fixed.value),
    params.budget,
  );

  return search.kind === 'found' ? search.needed : null;
};

// A graph a search with other rules than an install found for a project.
export type ProjectGraph = {
  // Without the toolchain, which the caller settled before.
  lockfile: LockfileFormat2;
  // Every range on a package of the graph.
  requirements: RangeRequirement[];
  // What the project has to change for the graph to stand; empty for a search that lifted no range. An override can be a
  // new one, for a version the range of a registry package keeps out.
  rangeChanges: ProjectRangeChange[];
  // What the graph holds that is too young for the project; empty for a search that kept to its minimum release age.
  youngVersions: YoungVersion[];
};

// The changes of the project that let its ranges, and those of the registry packages of the graph, admit the graph. An
// override holds in place of every range on its name, so none stands beside one.
const listGraphChanges = (
  context: SearchContext,
  decisions: Map<PackageName, Decision>,
): ProjectRangeChange[] =>
{
  const accepted: DependencyCombination = Object.fromEntries(
    [...decisions].map(([name, decision]) => [name, decision.version.version]),
  );
  const registryChanges = listRegistryChanges({ root: context.root, accepted: accepted, decisions: decisions });
  const keptOut = new Map(registryChanges.flatMap((change) => change.accepted).map((kept) => [kept.name, kept]));
  const projectChanges = listProjectChanges(context, accepted).filter((change) => !keptOut.has(change.accepted.name));

  return [
    ...projectChanges,
    ...[...keptOut.values()].map((kept): ProjectRangeChange => ({ kind: 'override', accepted: kept })),
  ];
};

// Overrides that lift every range on the names. Each lists the published versions, because * leaves out a prerelease and
// with it a locked one that has to stand.
const loadLiftingOverrides = async (
  loadDocument: LoadDocument,
  names: Set<PackageName>,
): Promise<BellResult<Overrides>> =>
{
  const documents = await loadDocuments(loadDocument, names);

  if (!documents.success)
  {
    return documents;
  }

  const overrides = documents.value.map((document): [PackageName, Range] =>
  {
    const versions = listPublishedVersions(document).map((version) => version.version);

    return [document.name, versions.length === 0 ? anyVersionRange : rangeSchema.parse(versions.join(' || '))];
  });

  return { success: true, value: Object.fromEntries(overrides) };
};

type ProjectGraphSearchFound = {
  kind: 'found';
  graph: ProjectGraph;
};

// No graph stands.
type ProjectGraphSearchNoGraph = {
  kind: 'no-graph';
};

// The search ran out of tries, so a graph may still exist.
type ProjectGraphSearchGaveUp = {
  kind: 'gave-up';
};

export type ProjectGraphSearchUnsuccessful = ProjectGraphSearchNoGraph | ProjectGraphSearchGaveUp;

export type ProjectGraphSearch = ProjectGraphSearchFound | ProjectGraphSearchUnsuccessful;

// Drops and orders the candidates of a name, which come in the order an install tries them.
type ArrangeVersions = (versions: PackageVersion[], name: PackageName) => PackageVersion[];

export const searchProjectGraph = async (
  params: Omit<ResolutionInputs, 'young' | 'released' | 'registry'> & {
    // Whether a version that is too young is taken where the graph needs it.
    young: YoungVersionSearchRule;
    // The names that leave their locks, decided before every other one.
    targets: Set<PackageName>;
    // The names every range on is lifted from.
    liftedNames: Set<PackageName>;
    // Left out for a project of one lockfile.
    yankLiftedVersions?: CandidateContext['yankLiftedVersions'];
    arrangeVersions: ArrangeVersions;
    // Counted down by this search, beside the bound it has of its own.
    budget: SearchBudget;
  },
): Promise<BellResult<ProjectGraphSearch>> =>
{
  const fixed = buildFixedGraph({ root: params.root, locals: params.locals });

  if (!fixed.success)
  {
    return fixed;
  }

  // The project by its own ranges and its minimum release age, against which the changes and the young versions of the
  // graph are told. The search below runs on a copy that may lift both.
  const context: SearchContext = {
    ...buildProjectContext(
      { ...params, young: { kind: 'wait' }, released: params.targets, registry: null },
      fixed.value,
    ),
    yankLiftedVersions: params.yankLiftedVersions ?? {},
    budget: params.budget,
  };
  const liftingOverrides = await loadLiftingOverrides(params.loadDocument, params.liftedNames);

  if (!liftingOverrides.success)
  {
    return liftingOverrides;
  }

  const outcome = await searchGraph(
    {
      ...context,
      root: { ...context.root, overrides: { ...context.root.overrides, ...liftingOverrides.value } },
      young: params.young,
    },
    (candidates, name) =>
    {
      const candidatesByVersion = new Map(candidates.map((candidate) => [candidate.version, candidate]));
      const arranged = params.arrangeVersions([...candidatesByVersion.keys()], name)
        .flatMap((version) => candidatesByVersion.get(version) ?? []);

      return params.young.kind === 'take'
        ? buildOldEnoughFirstArrangement(context, params.targets)(arranged, name)
        : arranged;
    },
  );

  switch (outcome.kind)
  {
    case 'aborted':
      return { success: false, error: outcome.error };
    case 'conflict':
      return { success: true, value: { kind: 'no-graph' } };
    case 'gave-up':
      return { success: true, value: { kind: 'gave-up' } };
    case 'resolved':
    {
      const graph: ProjectGraph = {
        lockfile: buildResolvedLockfile({ root: params.root, fixed: fixed.value, decisions: outcome.decisions }),
        requirements: outcome.requirements,
        rangeChanges: listGraphChanges(context, outcome.decisions),
        youngVersions: listYoungDecisions(context, outcome.decisions),
      };

      return { success: true, value: { kind: 'found', graph: graph } };
    }
  }
};

// Takes only what bell install takes: a young version waits, and no lock is released and no range lifted.
export const searchInstallableGraph = async (
  params: Pick<ResolutionInputs, 'root' | 'compiler' | 'locals' | 'loadDocument' | 'now' | 'locked'> & {
    // As for searchProjectGraph.
    yankLiftedVersions?: CandidateContext['yankLiftedVersions'];
    arrangeVersions: ArrangeVersions;
  },
): Promise<BellResult<ProjectGraphSearch>> =>
{
  return await searchProjectGraph({
    root: params.root,
    compiler: params.compiler,
    locals: params.locals,
    loadDocument: params.loadDocument,
    now: params.now,
    locked: params.locked,
    young: { kind: 'wait' },
    targets: new Set(),
    liftedNames: new Set(),
    yankLiftedVersions: params.yankLiftedVersions ?? {},
    arrangeVersions: params.arrangeVersions,
    budget: { versionTriesLeft: VERSION_TRY_MAX_COUNT },
  });
};

// Takes no version the platform has not accepted for the compiler of the project, and none outside the graphs it was
// accepted with, unless the entry of the name in unsafeDependencies or failedProofDependencies of the root lifts the
// rule for it.
export const resolveDependencies = async (params: ResolutionInputs): Promise<BellResult<Resolution>> =>
{
  const fixed = buildFixedGraph({ root: params.root, locals: params.locals });

  if (!fixed.success)
  {
    return fixed;
  }

  const context = buildProjectContext(params, fixed.value);
  const search = await searchVersions(context, params.readAhead);

  switch (search.kind)
  {
    case 'resolved':
      return {
        success: true,
        value: {
          lockfile: buildResolvedLockfile({ root: params.root, fixed: fixed.value, decisions: search.decisions }),
          requirements: search.requirements,
          passedOver: search.passedOver,
          releaseAgeHold: await loadReleaseAgeHold(context, search.decisions),
        },
      };
    case 'aborted':
    case 'conflict':
    case 'gave-up':
      return { success: false, error: await loadUnresolvedError(context, search) };
  }
};
