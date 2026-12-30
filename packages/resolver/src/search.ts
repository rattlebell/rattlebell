import type { Result } from '@rattlebell/contract/errors';
import type { Overrides } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { DependencyCombination } from '@rattlebell/contract/platform-checks';
import type { Range, Version } from '@rattlebell/contract/versions';

import type { LearnedConflicts, MendingVersions, OpenVersions } from './learned-conflicts.ts';
import type { KnownPackageVersions, PackageVersions, VersionSet } from './version-set.ts';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { getEffectiveRange } from '@rattlebell/contract/manifest';
import {
  findOwnEntry,
  listPackageEntries,
  listPackageNames,
  listSortedPackageEntries,
} from '@rattlebell/contract/names';
import { isVersionSatisfying } from '@rattlebell/contract/versions';

import { getOrBuildValue } from './get-or-build-value.ts';
import { findLearnedConflict, isConflictStanding, learnConflict } from './learned-conflicts.ts';
import { memoizeLoad } from './memoize-load.ts';
import {
  EMPTY_VERSION_SET,
  getAdmittedVersionSet,
  getOrBuildPackageVersions,
  getSingleVersionSet,
} from './version-set.ts';

// The versions one search may try. Measured, a graph without contradictions took one try per package up to 1,481 of
// them, and 13 packages that all contradict each other already exceed the bound. Reaching it took 1 to 2 s with 20 of
// those and 2 to 5 s with 64.
export const VERSION_TRY_MAX_COUNT = 20_000;

// Counts versions and no time, so a search ends the same way on every machine. Searches that share one count it down
// together.
export type SearchBudget = {
  versionTriesLeft: number;
};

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

// A search builds each one once, so within its outcome the same requirement is the same object.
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

// First the first conflict of the first candidate tried, as the search met it there or in an earlier branch, then the
// further ones: a missing version again only with a requirement no cause before it carries, a missing combination once
// per version of the holder and names it disputes.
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
  // Always empty: no conflict of an ended search has a culprit, a decided name another version of which could mend it.
  // It stays for the registry, which imports this package from outside this repository and may read it.
  culprits: Set<PackageName>;
};

// A bound ended the search, so nobody proved that no version fits.
type SearchOutcomeGaveUp = {
  kind: 'gave-up';
  // The packages of the conflicts the search met, the most frequent first; empty when it met none.
  conflictingNames: PackageName[];
};

// The outcomes of a search that no bound ended.
export type SearchOutcomeWithinBounds<TCandidate, TError> =
  | SearchOutcomeResolved<TCandidate>
  | SearchOutcomeAborted<TError>
  | SearchOutcomeConflict;

export type SearchOutcome<TCandidate, TError> = SearchOutcomeWithinBounds<TCandidate, TError> | SearchOutcomeGaveUp;

type MetConflict = {
  kind: 'conflict';
  causes: SearchConflictCauses;
  mendingVersions: MendingVersions;
};

// How the search ends below a version it tries; another version can still mend a conflict here.
type BranchOutcome<TCandidate, TError> =
  | SearchOutcomeResolved<TCandidate>
  | SearchOutcomeAborted<TError>
  | SearchOutcomeGaveUp
  | MetConflict;

type HeldCombinations = {
  all: DependencyCombination[];
  // Those no decision contradicts so far.
  agreeing: DependencyCombination[];
};

type SearchState<TCandidate> = {
  // In the order of the decisions, which orders the combinations and the requirements too.
  decisions: Map<PackageName, TCandidate>;
  // Of each decided version that more than its ranges bind.
  combinations: Map<PackageName, HeldCombinations>;
  requirements: RangeRequirement[];
  openVersions: OpenVersions;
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
  // Of every name whose candidates are loaded.
  versionsByName: Map<PackageName, PackageVersions>;
  // Built once per candidate, so one requirement is one object in every branch of the search.
  requirementsByCandidate: Map<SearchCandidate, RangeRequirement[]>;
  learned: LearnedConflicts<MetConflict>;
  // How often each name stood in a conflict the search met itself; one found again among the learned counts no more.
  conflictCounts: Map<PackageName, number>;
  // Each try counts against every one of them.
  budgets: SearchBudget[];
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

export const listVersionsSatisfyingAll = <TVersion extends { version: Version; }>(
  versions: TVersion[],
  requirements: RangeRequirement[],
): TVersion[] =>
{
  return versions.filter((version) =>
  {
    return requirements.every((requirement) => isVersionSatisfying(version.version, requirement.range));
  });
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
    const combinedVersion = findOwnEntry(combination, name);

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

const getVersionRequirements = (params: {
  context: SearchContext<SearchCandidate, unknown>;
  name: PackageName;
  candidate: SearchCandidate;
}): RangeRequirement[] =>
{
  return getOrBuildValue(params.context.requirementsByCandidate, params.candidate, () =>
  {
    const { version, dependencies } = params.candidate.version;
    const requester: Requester = { kind: 'registry', name: params.name, version: version };

    return listSortedPackageEntries(dependencies).map(([dependencyName, range]) =>
    {
      return buildRangeRequirement(params.context.overrides, {
        name: dependencyName,
        declaredRange: range,
        requester: requester,
      });
    });
  });
};

const listUndecidedNames = (state: SearchState<unknown>): PackageName[] =>
{
  const requiredNames = new Set(state.requirements.map((requirement) => requirement.name));

  return [...requiredNames].filter((name) => !state.decisions.has(name));
};

// Of a name the search tries or has decided, so its candidates are loaded.
const getLoadedVersions = (context: SearchContext<SearchCandidate, unknown>, name: PackageName): PackageVersions =>
{
  const versions = context.versionsByName.get(name);

  if (versions === undefined)
  {
    throw new Error(`The search decides ${name} before it loaded its candidates.`);
  }

  return versions;
};

// Empty for a fixed name, which the search never loads.
const getRequiredVersionSet = (
  context: SearchContext<SearchCandidate, unknown>,
  requirement: RangeRequirement,
): VersionSet =>
{
  const versions = context.versionsByName.get(requirement.name);

  return versions === undefined ? EMPTY_VERSION_SET : getAdmittedVersionSet(versions, requirement.range);
};

// Leaves out the names whose candidates are not loaded yet; searchDecisions adds them once they are.
const narrowOpenVersions = (params: {
  context: SearchContext<SearchCandidate, unknown>;
  openVersions: OpenVersions;
  requirements: RangeRequirement[];
}): OpenVersions =>
{
  const narrowed: OpenVersions = new Map(params.openVersions);

  for (const requirement of params.requirements)
  {
    const versions = params.context.versionsByName.get(requirement.name);

    if (versions !== undefined)
    {
      const open = narrowed.get(requirement.name) ?? versions.all;

      narrowed.set(requirement.name, open & getAdmittedVersionSet(versions, requirement.range));
    }
  }

  return narrowed;
};

const addMendingVersions = (params: {
  mendingVersions: MendingVersions;
  name: PackageName;
  versions: VersionSet;
}): void =>
{
  const known = params.mendingVersions.get(params.name) ?? EMPTY_VERSION_SET;

  params.mendingVersions.set(params.name, known | params.versions);
};

const getOtherVersions = (params: {
  context: SearchContext<SearchCandidate, unknown>;
  name: PackageName;
  version: Version;
}): VersionSet =>
{
  const versions = getLoadedVersions(params.context, params.name);

  return versions.all & ~getSingleVersionSet(versions, params.version);
};

// Another version of the package that asks mends it, or one of the name inside the range.
const buildRequirementMendingVersions = (params: {
  context: SearchContext<SearchCandidate, unknown>;
  requirement: RangeRequirement;
  // The versions of the name inside the range.
  requiredVersions: VersionSet;
}): MendingVersions =>
{
  const { name, requester } = params.requirement;
  const mendingVersions: MendingVersions = new Map([[name, params.requiredVersions]]);

  if (requester.kind === 'registry')
  {
    addMendingVersions({
      mendingVersions: mendingVersions,
      name: requester.name,
      versions: getOtherVersions({ context: params.context, name: requester.name, version: requester.version }),
    });
  }

  return mendingVersions;
};

export const listRequesterNames = (requirements: RangeRequirement[]): PackageName[] =>
{
  return requirements.flatMap((requirement) =>
  {
    return requirement.requester.kind === 'registry' ? [requirement.requester.name] : [];
  });
};

const listCauseNames = (cause: SearchConflictCause): PackageName[] =>
{
  switch (cause.kind)
  {
    case 'name-taken':
      return [cause.requirement.name, ...listRequesterNames([cause.requirement])];
    case 'version-missing':
      return [cause.name, ...listRequesterNames(cause.requirements)];
    case 'combination-missing':
      return [cause.missing.holder.name, ...cause.missing.acceptedWith.flatMap(listPackageNames)];
  }
};

const countConflictNames = (context: SearchContext<SearchCandidate, unknown>, conflict: MetConflict): void =>
{
  for (const name of new Set(conflict.causes.flatMap(listCauseNames)))
  {
    context.conflictCounts.set(name, (context.conflictCounts.get(name) ?? 0) + 1);
  }
};

// A new requirement that breaks what stands already: a fixed name, or a decided version outside its range.
const findRequirementConflict = (params: {
  context: SearchContext<SearchCandidate, unknown>;
  state: SearchState<SearchCandidate>;
  newRequirements: RangeRequirement[];
}): MetConflict | null =>
{
  for (const requirement of params.newRequirements)
  {
    const requiredVersions = getRequiredVersionSet(params.context, requirement);

    if (params.context.fixedNames.has(requirement.name))
    {
      return {
        kind: 'conflict',
        causes: [{ kind: 'name-taken', requirement: requirement }],
        mendingVersions: buildRequirementMendingVersions({
          context: params.context,
          requirement: requirement,
          requiredVersions: requiredVersions,
        }),
      };
    }

    const open = params.state.openVersions.get(requirement.name) ?? EMPTY_VERSION_SET;

    if (params.state.decisions.has(requirement.name) && (open & requiredVersions) === EMPTY_VERSION_SET)
    {
      const requirements = [
        ...params.state.requirements.filter((stated) => stated.name === requirement.name),
        requirement,
      ];

      return {
        kind: 'conflict',
        causes: [{ kind: 'version-missing', name: requirement.name, requirements: requirements }],
        mendingVersions: buildRequirementMendingVersions({
          context: params.context,
          requirement: requirement,
          requiredVersions: requiredVersions,
        }),
      };
    }
  }

  return null;
};

// Another version of the holder mends it, or per cut the version of the combination for the contradicted name decided
// first. One name per cut suffices: the combination agrees only once every name of its cut changed, so as long as this
// one does not, the conflict stands.
const buildCombinationMendingVersions = (
  context: SearchContext<SearchCandidate, unknown>,
  missing: MissingCombination,
): MendingVersions =>
{
  const { name, version } = missing.holder;
  const mendingVersions: MendingVersions = new Map([
    [name, getOtherVersions({ context: context, name: name, version: version })],
  ]);

  for (const cut of missing.acceptedWith)
  {
    for (const [contradictedName, combinedVersion] of listPackageEntries(cut).slice(0, 1))
    {
      addMendingVersions({
        mendingVersions: mendingVersions,
        name: contradictedName,
        versions: getSingleVersionSet(getLoadedVersions(context, contradictedName), combinedVersion),
      });
    }
  }

  return mendingVersions;
};

// The first decided version that agrees with the others in none of its combinations.
const findCombinationConflict = (
  context: SearchContext<SearchCandidate, unknown>,
  state: SearchState<SearchCandidate>,
): MetConflict | null =>
{
  for (const [name, decision] of state.decisions)
  {
    const held = state.combinations.get(name);

    if (held === undefined || held.agreeing.length > 0)
    {
      continue;
    }

    const acceptedWith = findContradictedCombinations(held.all, state.decisions);

    if (acceptedWith !== null)
    {
      const missing: MissingCombination = {
        kind: 'combination-missing',
        holder: { name: name, version: decision.version.version },
        acceptedWith: acceptedWith,
      };

      return {
        kind: 'conflict',
        causes: [{ kind: 'combination-missing', missing: missing, standingRequirements: state.requirements }],
        mendingVersions: buildCombinationMendingVersions(context, missing),
      };
    }
  }

  return null;
};

// What a cause tells, one key per fact. A requirement is its own key, since the search builds each one once.
const listCauseKeys = (cause: SearchConflictCause): (string | RangeRequirement)[] =>
{
  switch (cause.kind)
  {
    case 'name-taken':
      return [`${cause.kind} ${cause.requirement.name}`];
    case 'version-missing':
      return cause.requirements;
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

export const listAgreeingCombinations = (
  combinations: DependencyCombination[],
  graph: VersionGraph,
): DependencyCombination[] =>
{
  return combinations.filter((combination) => listContradictedVersions(combination, graph).length === 0);
};

// The combinations of every holder decided so far, held against the one name decided last.
const narrowCombinations = (
  combinations: Map<PackageName, HeldCombinations>,
  decided: VersionGraph,
): Map<PackageName, HeldCombinations> =>
{
  return new Map([...combinations].map(([holderName, held]) =>
  {
    return [holderName, { all: held.all, agreeing: listAgreeingCombinations(held.agreeing, decided) }];
  }));
};

const searchWithDecision = async <TCandidate extends SearchCandidate, TError>(params: {
  context: SearchContext<TCandidate, TError>;
  state: SearchState<TCandidate>;
  name: PackageName;
  candidate: TCandidate;
}): Promise<BranchOutcome<TCandidate, TError>> =>
{
  const newRequirements = getVersionRequirements({
    context: params.context,
    name: params.name,
    candidate: params.candidate,
  });
  const requirementConflict = findRequirementConflict({
    context: params.context,
    state: params.state,
    newRequirements: newRequirements,
  });

  if (requirementConflict !== null)
  {
    countConflictNames(params.context, requirementConflict);

    return requirementConflict;
  }

  // The decided version is set last: no range narrows it, not even one the version puts on its own name.
  const openVersions = narrowOpenVersions({
    context: params.context,
    openVersions: params.state.openVersions,
    requirements: newRequirements,
  }).set(
    params.name,
    getSingleVersionSet(getLoadedVersions(params.context, params.name), params.candidate.version.version),
  );
  const learnedConflict = findLearnedConflict({
    learned: params.context.learned,
    openVersions: openVersions,
    changedNames: [params.name, ...newRequirements.map((requirement) => requirement.name)],
  });

  if (learnedConflict !== null)
  {
    return learnedConflict;
  }

  const decisions = new Map(params.state.decisions).set(params.name, params.candidate);
  const combinations = narrowCombinations(params.state.combinations, new Map([[params.name, params.candidate]]));

  if (params.candidate.loadCombinations !== null)
  {
    const loaded = await params.candidate.loadCombinations();

    combinations.set(params.name, { all: loaded, agreeing: listAgreeingCombinations(loaded, decisions) });
  }

  const state: SearchState<TCandidate> = {
    decisions: decisions,
    combinations: combinations,
    requirements: [...params.state.requirements, ...newRequirements],
    openVersions: openVersions,
    rejections: params.state.rejections,
  };
  const combinationConflict = findCombinationConflict(params.context, state);

  if (combinationConflict !== null)
  {
    countConflictNames(params.context, combinationConflict);

    return combinationConflict;
  }

  const outcome = await searchDecisions(params.context, state);

  if (outcome.kind === 'conflict')
  {
    learnConflict({
      learned: params.context.learned,
      openVersions: params.state.openVersions,
      conflict: outcome,
    });
  }

  return outcome;
};

// Adds what mends the conflict of one candidate and leaves the candidate in place. Where the candidate requires a name,
// only a version its range admits does.
const addCandidateMendingVersions = (params: {
  context: SearchContext<SearchCandidate, unknown>;
  mendingVersions: MendingVersions;
  name: PackageName;
  candidate: SearchCandidate;
  conflict: MetConflict;
}): void =>
{
  const requirements = getVersionRequirements({
    context: params.context,
    name: params.name,
    candidate: params.candidate,
  });
  const requirementsByName = new Map(requirements.map((requirement) => [requirement.name, requirement]));

  for (const [mendingName, mending] of params.conflict.mendingVersions)
  {
    if (mendingName === params.name)
    {
      continue;
    }

    const requirement = requirementsByName.get(mendingName);
    const reachable = requirement === undefined
      ? mending
      : mending & getRequiredVersionSet(params.context, requirement);

    // A name the candidate does not require stays with an empty set too, because the conflict needs a graph with it.
    if (requirement === undefined || reachable !== EMPTY_VERSION_SET)
    {
      addMendingVersions({ mendingVersions: params.mendingVersions, name: mendingName, versions: reachable });
    }
  }
};

const hasVersionTryLeft = (budgets: SearchBudget[]): boolean =>
{
  return budgets.every((budget) => budget.versionTriesLeft > 0);
};

const removeVersionTry = (budgets: SearchBudget[]): void =>
{
  for (const budget of budgets)
  {
    budget.versionTriesLeft -= 1;
  }
};

const listConflictingNames = (conflictCounts: Map<PackageName, number>): PackageName[] =>
{
  return [...conflictCounts]
    .toSorted((left, right) => right[1] - left[1] || compareCodeUnits(left[0], right[0]))
    .map(([name]) => name);
};

const searchCandidates = async <TCandidate extends SearchCandidate, TError>(params: {
  context: SearchContext<TCandidate, TError>;
  state: SearchState<TCandidate>;
  name: PackageName;
  candidates: TCandidate[];
}): Promise<BranchOutcome<TCandidate, TError>> =>
{
  const versions = getLoadedVersions(params.context, params.name);
  const open = params.state.openVersions.get(params.name) ?? versions.all;
  const openCandidates = params.candidates.filter((candidate) =>
  {
    return (getSingleVersionSet(versions, candidate.version.version) & open) !== EMPTY_VERSION_SET;
  });
  // A version the ranges shut out could mend the conflict too. The packages that declare those ranges need no entry: once
  // one of them changes, the version is open again, and a conflict stands only while none of its versions here is open.
  const mendingVersions: MendingVersions = new Map([[params.name, versions.all & ~open]]);
  let rejections: SearchRejection[] = [];

  for (const candidate of openCandidates)
  {
    if (!hasVersionTryLeft(params.context.budgets))
    {
      return { kind: 'gave-up', conflictingNames: listConflictingNames(params.context.conflictCounts) };
    }

    removeVersionTry(params.context.budgets);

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

    // No version of this name mends a conflict that stands without it: jump back to a name that can.
    if (isConflictStanding(params.state.openVersions, outcome.mendingVersions))
    {
      return outcome;
    }

    addCandidateMendingVersions({
      context: params.context,
      mendingVersions: mendingVersions,
      name: params.name,
      candidate: candidate,
      conflict: outcome,
    });
    rejections = [...rejections, { version: candidate.version.version, causes: outcome.causes }];
  }

  const [firstRejection, ...furtherRejections] = rejections;

  if (firstRejection === undefined)
  {
    const requirements = params.state.requirements.filter((requirement) => requirement.name === params.name);

    const conflict: MetConflict = {
      kind: 'conflict',
      causes: [{ kind: 'version-missing', name: params.name, requirements: requirements }],
      mendingVersions: mendingVersions,
    };

    countConflictNames(params.context, conflict);

    return conflict;
  }

  const furtherCauses = furtherRejections.flatMap((rejection) => rejection.causes);

  return {
    kind: 'conflict',
    causes: joinDistinctCauses(firstRejection.causes, furtherCauses),
    mendingVersions: mendingVersions,
  };
};

const findNextName = (decidedFirst: Set<PackageName>, undecidedNames: PackageName[]): PackageName | null =>
{
  return undecidedNames.find((name) => decidedFirst.has(name)) ?? undecidedNames[0] ?? null;
};

// Depth first over the names, those of decidedFirst first, else in the order their first requirement stands; each
// conflict jumps back to the deepest name another version of which can mend it, and one that none mends ends the search.
const searchDecisions = async <TCandidate extends SearchCandidate, TError>(
  context: SearchContext<TCandidate, TError>,
  state: SearchState<TCandidate>,
): Promise<BranchOutcome<TCandidate, TError>> =>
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

  const openVersions = narrowOpenVersions({
    context: context,
    openVersions: state.openVersions,
    requirements: state.requirements.filter((requirement) => !state.openVersions.has(requirement.name)),
  });

  return await searchCandidates({
    context: context,
    state: { ...state, openVersions: openVersions },
    name: nextName,
    candidates: loaded.value,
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
  // A bound that several searches share, beside the VERSION_TRY_MAX_COUNT of each. Optional for the registry, whose
  // calls may name none.
  budget?: SearchBudget;
  // Shared by searches over the same packages, so each range is held against equal version lists once and not once per
  // search.
  knownPackageVersions?: KnownPackageVersions;
}): Promise<SearchOutcome<TCandidate, TError>> =>
{
  const knownPackageVersions: KnownPackageVersions = params.knownPackageVersions ?? new Map<string, PackageVersions>();
  const requirements = params.requirements.map((declared) => buildRangeRequirement(params.overrides, declared));
  const versionsByName = new Map<PackageName, PackageVersions>();
  const ownBudget: SearchBudget = { versionTriesLeft: VERSION_TRY_MAX_COUNT };
  const context: SearchContext<TCandidate, TError> = {
    fixedNames: params.fixedNames,
    overrides: params.overrides,
    decidedFirst: params.decidedFirst,
    loadCandidatesOnce: memoizeLoad(async (name) =>
    {
      const loaded = await params.loadCandidates(name);

      if (loaded.success)
      {
        const versions = loaded.value.map((candidate) => candidate.version.version);

        versionsByName.set(name, getOrBuildPackageVersions(knownPackageVersions, versions));
      }

      return loaded;
    }),
    versionsByName: versionsByName,
    requirementsByCandidate: new Map(),
    learned: new Map(),
    conflictCounts: new Map(),
    budgets: params.budget === undefined ? [ownBudget] : [ownBudget, params.budget],
  };
  const undecided: SearchState<TCandidate> = {
    decisions: new Map(),
    combinations: new Map(),
    requirements: [],
    openVersions: new Map(),
    rejections: new Map(),
  };
  const conflict = findRequirementConflict({ context: context, state: undecided, newRequirements: requirements });
  const outcome = conflict ?? await searchDecisions(context, { ...undecided, requirements: requirements });

  return outcome.kind === 'conflict'
    ? { kind: 'conflict', causes: outcome.causes, culprits: new Set() }
    : outcome;
};
