import type { Overrides } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { DependencyCombination } from '@rattlebell/contract/platform-checks';
import type { Range, Version } from '@rattlebell/contract/versions';

import { getEffectiveRange } from '@rattlebell/contract/manifest';
import { findPackageEntry, listSortedPackageEntries } from '@rattlebell/contract/names';
import { isVersionSatisfying } from '@rattlebell/contract/versions';

import { memoizeLoad } from './memoize-load.ts';

type RequesterRoot = {
  kind: 'root';
  name: PackageName;
};

type RequesterPath = {
  kind: 'path';
  name: PackageName;
};

type RequesterRegistry = {
  kind: 'registry';
  name: PackageName;
  version: Version;
};

export type Requester = RequesterRoot | RequesterPath | RequesterRegistry;

// As its requester declares it; the search puts an override in the place of the range.
export type DeclaredRequirement = {
  name: PackageName;
  declaredRange: Range;
  requester: Requester;
};

export type RangeRequirement = {
  name: PackageName;
  range: Range;
  // The range the requester declares, when an override of the root stands in its place.
  overriddenRange: Range | null;
  requester: Requester;
};

export type SearchCandidate = {
  version: {
    version: Version;
    dependencies: Record<PackageName, Range>;
  };
  // The version stands only in a graph that agrees with one of them; null when its ranges alone bind it. The search asks
  // for them only once it tries the version.
  loadCombinations: (() => Promise<DependencyCombination[]>) | null;
};

type LoadResultSuccess<TValue> = {
  success: true;
  value: TValue;
};

type LoadResultFailure<TError> = {
  success: false;
  error: TError;
};

export type LoadResult<TValue, TError> = LoadResultSuccess<TValue> | LoadResultFailure<TError>;

// The requirement asks the registry for a name that no version of the registry may take.
type SearchConflictCauseNameTaken = {
  kind: 'name-taken';
  requirement: RangeRequirement;
};

// No candidate of the name stands under these requirements.
type SearchConflictCauseVersionMissing = {
  kind: 'version-missing';
  name: PackageName;
  requirements: RangeRequirement[];
};

export type SearchConflictCause = SearchConflictCauseNameTaken | SearchConflictCauseVersionMissing;

type SearchOutcomeResolved<TCandidate> = {
  kind: 'resolved';
  // In the order of the decisions.
  decisions: Map<PackageName, TCandidate>;
  // Every requirement on the decided names, the ranges each decision satisfies.
  requirements: RangeRequirement[];
};

// A failure no other choice of version can mend: an error of loadCandidates.
type SearchOutcomeAborted<TError> = {
  kind: 'aborted';
  error: TError;
};

type SearchOutcomeConflict = {
  kind: 'conflict';
  // Of the first conflict met along the first candidates.
  cause: SearchConflictCause;
};

export type SearchOutcome<TCandidate, TError> =
  | SearchOutcomeResolved<TCandidate>
  | SearchOutcomeAborted<TError>
  | SearchOutcomeConflict;

type CulpableConflict = SearchOutcomeConflict & {
  // The decided names whose versions together cause the conflict: only another version of one of them can mend it.
  culprits: Set<PackageName>;
};

type BranchOutcome<TCandidate, TError> =
  | SearchOutcomeResolved<TCandidate>
  | SearchOutcomeAborted<TError>
  | CulpableConflict;

type SearchState<TCandidate> = {
  // In the order of the decisions, which orders the requirements too.
  decisions: Map<PackageName, TCandidate>;
  // Of each decided version that more than its ranges bind.
  combinations: Map<PackageName, DependencyCombination[]>;
  requirements: RangeRequirement[];
};

type SearchContext<TCandidate, TError> = {
  fixedNames: Set<PackageName>;
  overrides: Overrides;
  decidedFirst: Set<PackageName>;
  loadCandidatesOnce: (name: PackageName) => Promise<LoadResult<TCandidate[], TError>>;
};

type UnresolvableReasonUnsatisfied = {
  kind: 'unsatisfied';
  requirement: RangeRequirement;
};

type UnresolvableReasonRefused<TRefusal> = {
  kind: 'refused';
  refusal: TRefusal;
};

type UnresolvableReasonConflict = {
  kind: 'conflict';
};

export type UnresolvableReason<TRefusal> =
  | UnresolvableReasonUnsatisfied
  | UnresolvableReasonRefused<TRefusal>
  | UnresolvableReasonConflict;

const isVersionSatisfyingAll = (version: Version, requirements: RangeRequirement[]): boolean =>
{
  return requirements.every((requirement) => isVersionSatisfying(version, requirement.range));
};

export const listVersionsSatisfyingAll = <TVersion extends { version: Version; }>(
  versions: TVersion[],
  requirements: RangeRequirement[],
): TVersion[] =>
{
  return versions.filter((version) => isVersionSatisfyingAll(version.version, requirements));
};

// Why no version of a name stands under these requirements: each requirement alone first, then all of them together.
export const findUnresolvableReason = <TVersion extends { version: Version; }, TRefusal>(params: {
  published: TVersion[];
  requirements: RangeRequirement[];
  // Why the rule of the caller takes none of these versions, null when it could take one.
  findRefusal: (versions: TVersion[], requirements: RangeRequirement[]) => TRefusal | null;
}): UnresolvableReason<TRefusal> =>
{
  for (const requirement of params.requirements)
  {
    const satisfying = listVersionsSatisfyingAll(params.published, [requirement]);

    if (satisfying.length === 0)
    {
      return { kind: 'unsatisfied', requirement: requirement };
    }

    const requirementRefusal = params.findRefusal(satisfying, [requirement]);

    if (requirementRefusal !== null)
    {
      return { kind: 'refused', refusal: requirementRefusal };
    }
  }

  const matching = listVersionsSatisfyingAll(params.published, params.requirements);

  if (matching.length === 0)
  {
    return { kind: 'conflict' };
  }

  const refusal = params.findRefusal(matching, params.requirements);

  return refusal === null ? { kind: 'conflict' } : { kind: 'refused', refusal: refusal };
};

// The first decided name, in the order of the decisions, that stands in the combination with another version; null when
// the combination agrees with all of them.
export const findContradictingName = (
  combination: DependencyCombination,
  decisions: Map<PackageName, SearchCandidate>,
): PackageName | null =>
{
  for (const [name, decision] of decisions)
  {
    const combinedVersion = findPackageEntry(combination, name);

    if (combinedVersion !== null && combinedVersion !== decision.version.version)
    {
      return name;
    }
  }

  return null;
};

const buildRangeRequirement = (overrides: Overrides, declared: DeclaredRequirement): RangeRequirement =>
{
  const effective = getEffectiveRange({
    overrides: overrides,
    name: declared.name,
    declaredRange: declared.declaredRange,
  });

  return {
    name: declared.name,
    range: effective.range,
    overriddenRange: effective.overriddenRange,
    requester: declared.requester,
  };
};

const listVersionRequirements = (params: {
  overrides: Overrides;
  name: PackageName;
  version: SearchCandidate['version'];
}): RangeRequirement[] =>
{
  const requester: Requester = { kind: 'registry', name: params.name, version: params.version.version };

  return listSortedPackageEntries(params.version.dependencies).map(([dependencyName, range]) =>
  {
    return buildRangeRequirement(params.overrides, {
      name: dependencyName,
      declaredRange: range,
      requester: requester,
    });
  });
};

const listUndecidedNames = (state: SearchState<unknown>): PackageName[] =>
{
  const requiredNames = new Set(state.requirements.map((requirement) => requirement.name));

  return [...requiredNames].filter((name) => !state.decisions.has(name));
};

const listRegistryRequesterNames = (requirements: RangeRequirement[]): Set<PackageName> =>
{
  return new Set(requirements.flatMap((requirement) =>
  {
    return requirement.requester.kind === 'registry' ? [requirement.requester.name] : [];
  }));
};

// A new requirement that breaks what stands already: a fixed name, or a decided version outside its range.
const findRequirementConflict = (params: {
  fixedNames: Set<PackageName>;
  state: SearchState<SearchCandidate>;
  newRequirements: RangeRequirement[];
}): CulpableConflict | null =>
{
  for (const requirement of params.newRequirements)
  {
    const culprits = listRegistryRequesterNames([requirement]);

    if (params.fixedNames.has(requirement.name))
    {
      return { kind: 'conflict', cause: { kind: 'name-taken', requirement: requirement }, culprits: culprits };
    }

    const decision = params.state.decisions.get(requirement.name);

    if (decision !== undefined && !isVersionSatisfying(decision.version.version, requirement.range))
    {
      const requirements = [
        ...params.state.requirements.filter((stated) => stated.name === requirement.name),
        requirement,
      ];

      return {
        kind: 'conflict',
        cause: { kind: 'version-missing', name: requirement.name, requirements: requirements },
        culprits: culprits.add(requirement.name),
      };
    }
  }

  return null;
};

// The first decided version that agrees with the others in none of its combinations, and per combination the name that
// contradicts it; null when each version agrees in one.
const findCombinationCulprits = (
  combinations: Map<PackageName, DependencyCombination[]>,
  decisions: Map<PackageName, SearchCandidate>,
): Set<PackageName> | null =>
{
  for (const [name, versionCombinations] of combinations)
  {
    const contradictingNames = versionCombinations.flatMap((combination) =>
    {
      const contradictingName = findContradictingName(combination, decisions);

      return contradictingName === null ? [] : [contradictingName];
    });

    if (contradictingNames.length === versionCombinations.length)
    {
      return new Set([name, ...contradictingNames]);
    }
  }

  return null;
};

const searchWithDecision = async <TCandidate extends SearchCandidate, TError>(params: {
  context: SearchContext<TCandidate, TError>;
  state: SearchState<TCandidate>;
  name: PackageName;
  requirements: RangeRequirement[];
  candidate: TCandidate;
}): Promise<BranchOutcome<TCandidate, TError>> =>
{
  const newRequirements = listVersionRequirements({
    overrides: params.context.overrides,
    name: params.name,
    version: params.candidate.version,
  });
  const requirementConflict = findRequirementConflict({
    fixedNames: params.context.fixedNames,
    state: params.state,
    newRequirements: newRequirements,
  });

  if (requirementConflict !== null)
  {
    return requirementConflict;
  }

  const decisions = new Map(params.state.decisions).set(params.name, params.candidate);
  const combinations = new Map(params.state.combinations);

  if (params.candidate.loadCombinations !== null)
  {
    combinations.set(params.name, await params.candidate.loadCombinations());
  }

  const combinationCulprits = findCombinationCulprits(combinations, decisions);

  if (combinationCulprits !== null)
  {
    return {
      kind: 'conflict',
      cause: { kind: 'version-missing', name: params.name, requirements: params.requirements },
      culprits: combinationCulprits,
    };
  }

  return await searchDecisions(params.context, {
    decisions: decisions,
    combinations: combinations,
    requirements: [...params.state.requirements, ...newRequirements],
  });
};

const searchCandidates = async <TCandidate extends SearchCandidate, TError>(params: {
  context: SearchContext<TCandidate, TError>;
  state: SearchState<TCandidate>;
  name: PackageName;
  requirements: RangeRequirement[];
  candidates: TCandidate[];
}): Promise<BranchOutcome<TCandidate, TError>> =>
{
  const culprits = listRegistryRequesterNames(params.requirements);
  let firstCause: SearchConflictCause | null = null;

  for (const candidate of params.candidates)
  {
    const outcome = await searchWithDecision({
      context: params.context,
      state: params.state,
      name: params.name,
      requirements: params.requirements,
      candidate: candidate,
    });

    if (outcome.kind !== 'conflict')
    {
      return outcome;
    }

    // Another version of this name cannot mend a conflict it takes no part in: jump back to the deepest culprit.
    if (!outcome.culprits.has(params.name))
    {
      return outcome;
    }

    for (const culprit of outcome.culprits)
    {
      if (culprit !== params.name)
      {
        culprits.add(culprit);
      }
    }

    firstCause ??= outcome.cause;
  }

  return {
    kind: 'conflict',
    cause: firstCause ?? { kind: 'version-missing', name: params.name, requirements: params.requirements },
    culprits: culprits,
  };
};

const findNextName = (decidedFirst: Set<PackageName>, undecidedNames: PackageName[]): PackageName | null =>
{
  return undecidedNames.find((name) => decidedFirst.has(name)) ?? undecidedNames[0] ?? null;
};

// Depth first over the names, those of decidedFirst first, else in the order their first requirement stands; each
// conflict backjumps to its deepest culprit, and a conflict without one ends the search.
const searchDecisions = async <TCandidate extends SearchCandidate, TError>(
  context: SearchContext<TCandidate, TError>,
  state: SearchState<TCandidate>,
): Promise<BranchOutcome<TCandidate, TError>> =>
{
  const undecidedNames = listUndecidedNames(state);
  const nextName = findNextName(context.decidedFirst, undecidedNames);

  if (nextName === null)
  {
    return { kind: 'resolved', decisions: state.decisions, requirements: state.requirements };
  }

  // The whole frontier loads side by side; the memo keeps each answer until its name is decided.
  await Promise.all(undecidedNames.map((name) => context.loadCandidatesOnce(name)));
  const loaded = await context.loadCandidatesOnce(nextName);

  if (!loaded.success)
  {
    return { kind: 'aborted', error: loaded.error };
  }

  const requirements = state.requirements.filter((requirement) => requirement.name === nextName);

  return await searchCandidates({
    context: context,
    state: state,
    name: nextName,
    requirements: requirements,
    candidates: loaded.value.filter((candidate) => isVersionSatisfyingAll(candidate.version.version, requirements)),
  });
};

// One version per name, each inside every range on it and in a graph that agrees with one of its combinations.
export const searchDependencies = async <TCandidate extends SearchCandidate, TError>(params: {
  // The names no version of the registry may take.
  fixedNames: Set<PackageName>;
  overrides: Overrides;
  requirements: DeclaredRequirement[];
  // A name of these is decided as soon as it is required, before every other one.
  decidedFirst: Set<PackageName>;
  // Every candidate of the package, in the order the search tries them; the search filters them by the ranges.
  loadCandidates: (name: PackageName) => Promise<LoadResult<TCandidate[], TError>>;
}): Promise<SearchOutcome<TCandidate, TError>> =>
{
  const requirements = params.requirements.map((declared) => buildRangeRequirement(params.overrides, declared));
  const undecided: SearchState<TCandidate> = { decisions: new Map(), combinations: new Map(), requirements: [] };
  const conflict = findRequirementConflict({
    fixedNames: params.fixedNames,
    state: undecided,
    newRequirements: requirements,
  });

  if (conflict !== null)
  {
    return conflict;
  }

  const context: SearchContext<TCandidate, TError> = {
    fixedNames: params.fixedNames,
    overrides: params.overrides,
    decidedFirst: params.decidedFirst,
    loadCandidatesOnce: memoizeLoad(params.loadCandidates),
  };

  return await searchDecisions(context, { ...undecided, requirements: requirements });
};
