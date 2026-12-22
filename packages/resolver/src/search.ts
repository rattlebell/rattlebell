import type { Result } from '@rattlebell/contract/errors';
import type { Overrides } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { DependencyCombination } from '@rattlebell/contract/platform-checks';
import type { Range, Version } from '@rattlebell/contract/versions';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { getEffectiveRange } from '@rattlebell/contract/manifest';
import { findPackageEntry, listPackageNames, listSortedPackageEntries } from '@rattlebell/contract/names';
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

// The holder stands in no accepted graph here.
export type MissingCombination = {
  kind: 'combination-missing';
  holder: {
    name: PackageName;
    version: Version;
  };
  // Each combination of the holder, cut to the versions the graph contradicts.
  acceptedWith: DependencyCombination[];
};

export type SearchConflictCauseCombinationMissing = {
  kind: 'combination-missing';
  missing: MissingCombination;
  // Every requirement of the graph, those of the version the search was about to take included.
  standingRequirements: RangeRequirement[];
};

// The causes that ranges alone bring about.
export type SearchRangeConflictCause = SearchConflictCauseNameTaken | SearchConflictCauseVersionMissing;

export type SearchConflictCause = SearchRangeConflictCause | SearchConflictCauseCombinationMissing;

// First the first conflict met along the first candidates, then the further ones in the order the search met them: a
// missing version again only with a requirement no cause before it carries, a missing combination once per version of
// the holder and names it disputes.
export type SearchConflictCauses = [SearchConflictCause, ...SearchConflictCause[]];

// A version the search tried before the one it took.
export type SearchRejection = {
  version: Version;
  causes: SearchConflictCauses;
};

export type SearchOutcomeResolved<TCandidate> = {
  kind: 'resolved';
  // In the order of the decisions.
  decisions: Map<PackageName, TCandidate>;
  // Every requirement on the decided names, the ranges each decision satisfies.
  requirements: RangeRequirement[];
  // By decided name, in the order the search tried them; a name that took its first candidate stands not in it.
  rejections: Map<PackageName, SearchRejection[]>;
};

// A failure no other choice of version can mend: an error of loadCandidates.
type SearchOutcomeAborted<TError> = {
  kind: 'aborted';
  error: TError;
};

type SearchOutcomeConflict = {
  kind: 'conflict';
  causes: SearchConflictCauses;
  // The decided names whose versions together cause the conflict: only another version of one of them can mend it.
  culprits: Set<PackageName>;
};

export type SearchOutcome<TCandidate, TError> =
  | SearchOutcomeResolved<TCandidate>
  | SearchOutcomeAborted<TError>
  | SearchOutcomeConflict;

type SearchState<TCandidate> = {
  // In the order of the decisions, which orders the requirements too.
  decisions: Map<PackageName, TCandidate>;
  // Of each decided version that more than its ranges bind.
  combinations: Map<PackageName, DependencyCombination[]>;
  requirements: RangeRequirement[];
  rejections: Map<PackageName, SearchRejection[]>;
};

export type VersionGraph = Map<PackageName, {
  version: {
    // null when the graph takes the name from no version of the registry, as a lockfile can; the search never sets it.
    version: Version | null;
  };
}>;

type SearchContext<TCandidate, TError> = {
  fixedNames: Set<PackageName>;
  overrides: Overrides;
  decidedFirst: Set<PackageName>;
  loadCandidatesOnce: (name: PackageName) => Promise<Result<TCandidate[], TError>>;
};

type UnresolvableReasonUnsatisfied = {
  kind: 'unsatisfied';
  requirement: RangeRequirement;
};

type UnresolvableReasonRefused<TRefusal> = {
  kind: 'refused';
  refusal: TRefusal;
};

// The ranges leave no version together.
type UnresolvableReasonConflict = {
  kind: 'conflict';
};

// The ranges leave these versions together, and the rule of the caller did not refuse them as a whole.
type UnresolvableReasonUnrefused<TVersion> = {
  kind: 'unrefused';
  matching: TVersion[];
};

export type UnresolvableReason<TVersion, TRefusal> =
  | UnresolvableReasonUnsatisfied
  | UnresolvableReasonRefused<TRefusal>
  | UnresolvableReasonConflict
  | UnresolvableReasonUnrefused<TVersion>;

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
export const buildUnresolvableReason = <TVersion extends { version: Version; }, TRefusal>(params: {
  published: TVersion[];
  requirements: RangeRequirement[];
  // Why the rule of the caller takes none of these versions, null when it could take one.
  findRefusal: (versions: TVersion[], requirements: RangeRequirement[]) => TRefusal | null;
}): UnresolvableReason<TVersion, TRefusal> =>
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

  return refusal === null ? { kind: 'unrefused', matching: matching } : { kind: 'refused', refusal: refusal };
};

// Each name of the graph that stands in the combination with another version, with the version of the combination, in
// the order of the graph; empty when the two agree.
export const listContradictedVersions = (
  combination: DependencyCombination,
  graph: VersionGraph,
): [PackageName, Version][] =>
{
  return [...graph].flatMap(([name, decision]): [PackageName, Version][] =>
  {
    const combinedVersion = findPackageEntry(combination, name);

    return combinedVersion === null || combinedVersion === decision.version.version ? [] : [[name, combinedVersion]];
  });
};

// null when one combination agrees with the graph; else each cut to the versions the graph contradicts, in the order of
// the graph, and each cut once. No combination at all is a contradiction too.
export const findContradictedCombinations = (
  combinations: DependencyCombination[],
  graph: VersionGraph,
): DependencyCombination[] | null =>
{
  const cutsByText = new Map<string, DependencyCombination>();

  for (const combination of combinations)
  {
    const contradictedVersions = listContradictedVersions(combination, graph);

    if (contradictedVersions.length === 0)
    {
      return null;
    }

    // Every cut follows the order of the graph, so equal cuts have equal texts.
    cutsByText.set(JSON.stringify(contradictedVersions), Object.fromEntries(contradictedVersions));
  }

  return [...cutsByText.values()];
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
}): SearchOutcomeConflict | null =>
{
  for (const requirement of params.newRequirements)
  {
    const culprits = listRegistryRequesterNames([requirement]);

    if (params.fixedNames.has(requirement.name))
    {
      return { kind: 'conflict', causes: [{ kind: 'name-taken', requirement: requirement }], culprits: culprits };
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
        causes: [{ kind: 'version-missing', name: requirement.name, requirements: requirements }],
        culprits: culprits.add(requirement.name),
      };
    }
  }

  return null;
};

// The first decided version that agrees with the others in none of its combinations; its culprits are the version itself
// and, per combination, the contradicted name decided first.
const findCombinationConflict = (state: SearchState<SearchCandidate>): SearchOutcomeConflict | null =>
{
  for (const [name, decision] of state.decisions)
  {
    const combinations = state.combinations.get(name);

    if (combinations === undefined)
    {
      continue;
    }

    const acceptedWith = findContradictedCombinations(combinations, state.decisions);

    if (acceptedWith !== null)
    {
      const contradictedNames = acceptedWith.flatMap((combination) => listPackageNames(combination).slice(0, 1));

      return {
        kind: 'conflict',
        causes: [{
          kind: 'combination-missing',
          missing: {
            kind: 'combination-missing',
            holder: { name: name, version: decision.version.version },
            acceptedWith: acceptedWith,
          },
          standingRequirements: state.requirements,
        }],
        culprits: new Set([name, ...contradictedNames]),
      };
    }
  }

  return null;
};

// What a cause tells, one key per fact. Each branch builds its requirements anew, so their texts compare them by value.
const listCauseKeys = (cause: SearchConflictCause): string[] =>
{
  switch (cause.kind)
  {
    case 'name-taken':
      return [`${cause.kind} ${cause.requirement.name}`];
    case 'version-missing':
      return cause.requirements.map((requirement) => `${cause.kind} ${JSON.stringify(requirement)}`);
    case 'combination-missing':
    {
      const { holder, acceptedWith } = cause.missing;
      const disputedNames = [...new Set(acceptedWith.flatMap(listPackageNames))].toSorted(compareCodeUnits);

      return [`${cause.kind} ${holder.name}@${holder.version} ${disputedNames.join(' ')}`];
    }
  }
};

// Keeps a further cause only when it brings a new key, so the packages and their requirements bound the number of causes
// and not the steps of the search.
const joinDistinctCauses = (
  firstCauses: SearchConflictCauses,
  furtherCauses: SearchConflictCause[],
): SearchConflictCauses =>
{
  const joined: SearchConflictCauses = [...firstCauses];
  const joinedKeys = new Set(firstCauses.flatMap(listCauseKeys));

  for (const cause of furtherCauses)
  {
    const newKeys = listCauseKeys(cause).filter((key) => !joinedKeys.has(key));

    if (newKeys.length > 0)
    {
      newKeys.forEach((key) => joinedKeys.add(key));
      joined.push(cause);
    }
  }

  return joined;
};

const searchWithDecision = async <TCandidate extends SearchCandidate, TError>(params: {
  context: SearchContext<TCandidate, TError>;
  state: SearchState<TCandidate>;
  name: PackageName;
  candidate: TCandidate;
}): Promise<SearchOutcome<TCandidate, TError>> =>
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

  const combinations = new Map(params.state.combinations);

  if (params.candidate.loadCombinations !== null)
  {
    combinations.set(params.name, await params.candidate.loadCombinations());
  }

  const state: SearchState<TCandidate> = {
    decisions: new Map(params.state.decisions).set(params.name, params.candidate),
    combinations: combinations,
    requirements: [...params.state.requirements, ...newRequirements],
    rejections: params.state.rejections,
  };

  return findCombinationConflict(state) ?? await searchDecisions(params.context, state);
};

const searchCandidates = async <TCandidate extends SearchCandidate, TError>(params: {
  context: SearchContext<TCandidate, TError>;
  state: SearchState<TCandidate>;
  name: PackageName;
  requirements: RangeRequirement[];
  candidates: TCandidate[];
}): Promise<SearchOutcome<TCandidate, TError>> =>
{
  const culprits = listRegistryRequesterNames(params.requirements);
  let rejections: SearchRejection[] = [];

  for (const candidate of params.candidates)
  {
    const state = rejections.length === 0
      ? params.state
      : { ...params.state, rejections: new Map(params.state.rejections).set(params.name, rejections) };
    const outcome = await searchWithDecision({
      context: params.context,
      state: state,
      name: params.name,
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

    rejections = [...rejections, { version: candidate.version.version, causes: outcome.causes }];
  }

  const [firstRejection, ...furtherRejections] = rejections;

  if (firstRejection === undefined)
  {
    return {
      kind: 'conflict',
      causes: [{ kind: 'version-missing', name: params.name, requirements: params.requirements }],
      culprits: culprits,
    };
  }

  const furtherCauses = furtherRejections.flatMap((rejection) => rejection.causes);

  return {
    kind: 'conflict',
    causes: joinDistinctCauses(firstRejection.causes, furtherCauses),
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
): Promise<SearchOutcome<TCandidate, TError>> =>
{
  const undecidedNames = listUndecidedNames(state);
  const nextName = findNextName(context.decidedFirst, undecidedNames);

  if (nextName === null)
  {
    return {
      kind: 'resolved',
      decisions: state.decisions,
      requirements: state.requirements,
      rejections: state.rejections,
    };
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
  loadCandidates: (name: PackageName) => Promise<Result<TCandidate[], TError>>;
}): Promise<SearchOutcome<TCandidate, TError>> =>
{
  const requirements = params.requirements.map((declared) => buildRangeRequirement(params.overrides, declared));
  const undecided: SearchState<TCandidate> = {
    decisions: new Map(),
    combinations: new Map(),
    requirements: [],
    rejections: new Map(),
  };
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
