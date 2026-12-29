import type { BellResult } from '@rattlebell/contract/errors';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { PackageName } from '@rattlebell/contract/names';
import type { PackageDocument } from '@rattlebell/contract/package-document';
import type { Version } from '@rattlebell/contract/versions';
import type { CandidateContext, CombinedVersionRefusal } from '@rattlebell/resolver/version-refusals';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { findLockedRegistryPackage } from '@rattlebell/contract/lockfile';
import { compareVersions } from '@rattlebell/contract/versions';
import { buildCandidateContext, findCombinedVersionRefusal } from '@rattlebell/resolver/version-refusals';

import type { PackageChangeMoved } from '../../lib/locked-packages.ts';
import type { LoadDocument, ProjectGraphSearch, ProjectGraphSearchUnsuccessful, ResolutionInputs } from '../resolve.ts';
import type { BisectState, SearchedChange } from './search.ts';

import { collectReachableNames, listLockedRegistryVersions, listPackageChanges } from '../../lib/locked-packages.ts';
import { findIntegrityMismatchError } from '../resolution-errors.ts';
import { searchWaitingGraph } from '../resolve.ts';

export type BisectInputs = Pick<ResolutionInputs, 'root' | 'compiler' | 'locals' | 'loadDocument' | 'now'> & {
  earlier: LockfileFormat2;
  // Of the project as it stands.
  current: LockfileFormat2;
};

export type BisectedVersion = {
  name: PackageName;
  version: Version;
};

// The version of every package of a change at one step, by the name of the package.
export type StepVersions = Map<PackageName, Version>;

// A package that moved, or several that only fit together.
export type BisectChange = SearchedChange & {
  // By name. leftVersion is where the package starts, which a replaced start puts behind that of the earlier lockfile.
  packages: [PackageChangeMoved, ...PackageChangeMoved[]];
  // One entry for each step, both ends among them. No package goes back from one to the next.
  steps: StepVersions[];
};

// A package that cannot stand at the version of the earlier lockfile today.
export type ReplacedStart = {
  name: PackageName;
  earlierVersion: Version;
  // The one it starts at instead: on the way to its current version, or any other one, also a lower one, where the
  // current lockfile lacks the package.
  startVersion: Version;
  // null where only the ranges or the graphs the platform accepted keep the earlier version out.
  refusal: CombinedVersionRefusal | null;
};

// The proof with the version gave no answer, or none was possible.
type LeftOutReasonUnanswered = {
  kind: 'unanswered';
  // A sentence.
  text: string;
};

// No step holds the version, since no versions of the other packages of its change were found that fit beside it.
type LeftOutReasonPassedOver = {
  kind: 'passed-over';
};

export type LeftOutReason = CombinedVersionRefusal | LeftOutReasonUnanswered | LeftOutReasonPassedOver;

// A version between the two ends of a change that says nothing about it.
export type LeftOutVersion = {
  name: PackageName;
  version: Version;
  reason: LeftOutReason;
};

export type BisectPlan = {
  // In the order of the search: each behind what it needs.
  changes: BisectChange[];
  // By name.
  replacedStarts: ReplacedStart[];
  // Those no step holds, known before any proof.
  leftOut: LeftOutVersion[];
};

type StateGraphSearchFound = {
  kind: 'found';
  // For the current state the one of the project as it stands, with its toolchains; without them for every other state.
  lockfile: LockfileFormat2;
};

export type StateGraphSearch = StateGraphSearchFound | ProjectGraphSearchUnsuccessful;

// What a package may take in a search, in the order to try it.
type VersionsByName = Map<PackageName, Version[]>;

type MovedPackage = {
  change: PackageChangeMoved;
  document: PackageDocument;
};

type JudgedVersion = {
  version: Version;
  // null for a version a graph may hold.
  refusal: CombinedVersionRefusal | null;
};

// A moved package that does not start at its current version.
type SteppedPackage = {
  // From its start.
  change: PackageChangeMoved;
  // From its start to its current version, without the refused ones between.
  versions: Version[];
  // The refused ones between.
  leftOut: LeftOutVersion[];
};

type PlannedPackage = {
  // null for a package that starts at its earlier version.
  replacedStart: ReplacedStart | null;
  // null for a package that starts at its current version.
  stepped: SteppedPackage | null;
};

type NeedsSearch = {
  neededNames: PackageName[];
  // Whether no graph was found with the package alone at its current version and what it needs.
  isTiedToCurrent: boolean;
};

type ChangeGroup = {
  // By name.
  packages: [SteppedPackage, ...SteppedPackage[]];
  // Outside the group, those they need in turn among them.
  neededNames: PackageName[];
  isTiedToCurrent: boolean;
};

// The packages of a group that step along a path together, and the versions of the moved ones outside of it.
type GroupPath = {
  packages: SteppedPackage[];
  outsideVersions: VersionsByName;
};

// Strictly between the two versions, in the order from the first one to the second one, which can be the lower one.
export const listVersionsBetween = <TEntry extends { version: Version; }>(
  entries: TEntry[],
  ends: { from: Version; to: Version; },
): TEntry[] =>
{
  const isDowngrade = compareVersions(ends.from, ends.to) > 0;
  const compareAlong = (left: Version, right: Version): number =>
  {
    return isDowngrade ? compareVersions(right, left) : compareVersions(left, right);
  };

  return entries
    .filter(({ version }) => compareAlong(ends.from, version) < 0 && compareAlong(version, ends.to) < 0)
    .toSorted((left, right) => compareAlong(left.version, right.version));
};

const listVersionsAlong = (change: PackageChangeMoved, document: PackageDocument): Version[] =>
{
  const between = listVersionsBetween(document.versions, { from: change.leftVersion, to: change.tookVersion });

  return [change.leftVersion, ...between.map(({ version }) => version), change.tookVersion];
};

// The current entry of a name both lockfiles hold.
const buildHeldLockfile = (inputs: BisectInputs): LockfileFormat2 =>
{
  return { formatVersion: 2, packages: { ...inputs.earlier.packages, ...inputs.current.packages } };
};

// A lock lifts the yank of its own version, and a search takes one lock for each name. A package that moved has two, so
// its document lifts the yank of the earlier one.
const buildHeldDocumentLoader = (inputs: BisectInputs): LoadDocument =>
{
  return async (name) =>
  {
    const loaded = await inputs.loadDocument(name);
    const earlierVersion = findLockedRegistryPackage(inputs.earlier, name)?.version ?? null;

    if (!loaded.success || earlierVersion === null)
    {
      return loaded;
    }

    const versions = loaded.value.versions.map((version) =>
    {
      return version.version === earlierVersion ? { ...version, yank: null } : version;
    });

    return { success: true, value: { ...loaded.value, versions: versions } };
  };
};

// A name in both lockfiles stands at its current version, unless versionsByName holds it. One in a single lockfile
// prefers the version there and may take another one.
const searchBoundGraph = async (
  inputs: BisectInputs,
  versionsByName: VersionsByName,
): Promise<BellResult<ProjectGraphSearch>> =>
{
  const currentVersions = listLockedRegistryVersions(inputs.current)
    .filter(({ name }) => findLockedRegistryPackage(inputs.earlier, name) !== null)
    .map(({ name, version }): [PackageName, Version[]] => [name, [version]]);
  const boundVersions: VersionsByName = new Map([...currentVersions, ...versionsByName]);

  return await searchWaitingGraph({
    root: inputs.root,
    compiler: inputs.compiler,
    locals: inputs.locals,
    loadDocument: buildHeldDocumentLoader(inputs),
    now: inputs.now,
    locked: buildHeldLockfile(inputs),
    arrangeVersions: (versions, name) =>
    {
      const bound = boundVersions.get(name);

      return bound === undefined
        ? versions
        : bound.flatMap((version) => versions.find((candidate) => candidate.version === version) ?? []);
    },
  });
};

// A search holds one lock of a name against its document, and a moved package has two. The lock of a package the current
// lockfile lacks is left to the search that reaches it.
const validateIntegrities = async (inputs: BisectInputs): Promise<BellResult<null>> =>
{
  const names = listLockedRegistryVersions(inputs.current).map(({ name }) => name);
  const loadedDocuments = await Promise.all(names.map((name) => inputs.loadDocument(name)));

  for (const loaded of loadedDocuments)
  {
    if (!loaded.success)
    {
      return loaded;
    }

    for (const lockfile of [inputs.earlier, inputs.current])
    {
      const error = findIntegrityMismatchError({
        name: loaded.value.name,
        document: loaded.value,
        lockedPackage: findLockedRegistryPackage(lockfile, loaded.value.name),
      });

      if (error !== null)
      {
        return { success: false, error: error };
      }
    }
  }

  return { success: true, value: null };
};

const loadMovedPackages = async (inputs: BisectInputs): Promise<BellResult<MovedPackage[]>> =>
{
  const loadDocument = buildHeldDocumentLoader(inputs);
  const moved: MovedPackage[] = [];

  for (const change of listPackageChanges(inputs.earlier, inputs.current.packages))
  {
    if (change.kind !== 'moved')
    {
      continue;
    }

    const document = await loadDocument(change.name);

    if (!document.success)
    {
      return document;
    }

    moved.push({ change: change, document: document.value });
  }

  return { success: true, value: moved };
};

const buildHeldContext = (inputs: BisectInputs): CandidateContext =>
{
  return buildCandidateContext({
    root: inputs.root,
    compiler: inputs.compiler,
    now: inputs.now,
    locked: buildHeldLockfile(inputs),
  });
};

// From the earlier version to the current one.
const judgeVersionsAlong = (context: CandidateContext, moved: MovedPackage): JudgedVersion[] =>
{
  return listVersionsAlong(moved.change, moved.document).map((version) =>
  {
    const refusal = findCombinedVersionRefusal({
      context: context,
      name: moved.change.name,
      document: moved.document,
      version: version,
    });

    return { version: version, refusal: refusal };
  });
};

const planMovedPackage = (params: {
  context: CandidateContext;
  moved: MovedPackage;
  // The graph nearest to the earlier lockfile, null where none was found.
  base: LockfileFormat2 | null;
}): PlannedPackage =>
{
  const { change } = params.moved;
  const judged = judgeVersionsAlong(params.context, params.moved);
  // The base can lack a package that only another one brings at its current version.
  const startVersion = params.base === null
    ? change.leftVersion
    : findLockedRegistryPackage(params.base, change.name)?.version
      ?? judged.find(({ refusal }) => refusal === null)?.version
      ?? change.tookVersion;
  const between = listVersionsBetween(judged, { from: startVersion, to: change.tookVersion });
  const replacedStart: ReplacedStart = {
    name: change.name,
    earlierVersion: change.leftVersion,
    startVersion: startVersion,
    refusal: judged[0]?.refusal ?? null,
  };
  const stepped: SteppedPackage = {
    change: { ...change, leftVersion: startVersion },
    versions: [
      startVersion,
      ...between.filter(({ refusal }) => refusal === null).map(({ version }) => version),
      change.tookVersion,
    ],
    leftOut: between.flatMap(({ version, refusal }): LeftOutVersion[] =>
    {
      return refusal === null ? [] : [{ name: change.name, version: version, reason: refusal }];
    }),
  };

  return {
    replacedStart: startVersion === change.leftVersion ? null : replacedStart,
    stepped: startVersion === change.tookVersion ? null : stepped,
  };
};

// A search binds no package that the current lockfile lacks, so the base can hold one at another version than the
// earlier lockfile.
const loadRemovedStarts = async (params: {
  inputs: BisectInputs;
  context: CandidateContext;
  base: LockfileFormat2;
}): Promise<BellResult<ReplacedStart[]>> =>
{
  const loadDocument = buildHeldDocumentLoader(params.inputs);
  const starts: ReplacedStart[] = [];

  for (const change of listPackageChanges(params.inputs.earlier, params.inputs.current.packages))
  {
    const startVersion = findLockedRegistryPackage(params.base, change.name)?.version ?? null;

    if (change.kind !== 'removed' || startVersion === null || startVersion === change.leftVersion)
    {
      continue;
    }

    const document = await loadDocument(change.name);

    if (!document.success)
    {
      return document;
    }

    starts.push({
      name: change.name,
      earlierVersion: change.leftVersion,
      startVersion: startVersion,
      refusal: findCombinedVersionRefusal({
        context: params.context,
        name: change.name,
        document: document.value,
        version: change.leftVersion,
      }),
    });
  }

  return { success: true, value: starts };
};

const searchNeeds = async (params: {
  inputs: BisectInputs;
  packages: SteppedPackage[];
  name: PackageName;
}): Promise<BellResult<NeedsSearch>> =>
{
  const versionsByName: VersionsByName = new Map(params.packages.map(({ change }) =>
  {
    return [
      change.name,
      change.name === params.name ? [change.tookVersion] : [change.leftVersion, change.tookVersion],
    ];
  }));
  const search = await searchBoundGraph(params.inputs, versionsByName);

  if (!search.success)
  {
    return search;
  }

  if (search.value.kind !== 'found')
  {
    return { success: true, value: { neededNames: [], isTiedToCurrent: true } };
  }

  const { lockfile } = search.value.graph;
  const neededNames = params.packages
    .filter(({ change }) =>
    {
      return change.name !== params.name
        && findLockedRegistryPackage(lockfile, change.name)?.version === change.tookVersion;
    })
    .map(({ change }) => change.name);

  return { success: true, value: { neededNames: neededNames, isTiedToCurrent: false } };
};

const loadNeeds = async (
  inputs: BisectInputs,
  packages: SteppedPackage[],
): Promise<BellResult<Map<PackageName, NeedsSearch>>> =>
{
  const needsByName = new Map<PackageName, NeedsSearch>();

  for (const { change } of packages)
  {
    const needs = await searchNeeds({ inputs: inputs, packages: packages, name: change.name });

    if (!needs.success)
    {
      return needs;
    }

    needsByName.set(change.name, needs.value);
  }

  return { success: true, value: needsByName };
};

// The packages that need each other form one group.
const buildChangeGroups = (
  packages: SteppedPackage[],
  needsByName: Map<PackageName, NeedsSearch>,
): ChangeGroup[] =>
{
  const reachedByName = new Map(packages.map(({ change }) =>
  {
    const reachedNames = collectReachableNames({
      startNames: [change.name],
      getNextNames: (name) => needsByName.get(name)?.neededNames ?? [],
    });

    return [change.name, new Set(reachedNames.keys())];
  }));
  const isReaching = (from: PackageName, to: PackageName): boolean =>
  {
    return reachedByName.get(from)?.has(to) ?? false;
  };

  return packages.flatMap((stepped, i): ChangeGroup[] =>
  {
    const { name } = stepped.change;
    const isMember = (other: SteppedPackage): boolean =>
    {
      return isReaching(name, other.change.name) && isReaching(other.change.name, name);
    };

    if (packages.slice(0, i).some(isMember))
    {
      return [];
    }

    const furtherMembers = packages.slice(i + 1).filter(isMember);
    const memberNames = new Set([stepped, ...furtherMembers].map((member) => member.change.name));

    return [{
      packages: [stepped, ...furtherMembers],
      neededNames: [...reachedByName.get(name) ?? []].filter((neededName) => !memberNames.has(neededName)),
      isTiedToCurrent: needsByName.get(name)?.isTiedToCurrent ?? false,
    }];
  });
};

// Each behind what it needs, then those tied to the current graph last, then by name.
const orderChangeGroups = (groups: ChangeGroup[]): ChangeGroup[] =>
{
  const waiting = groups.toSorted((left, right) =>
  {
    return Number(left.isTiedToCurrent) - Number(right.isTiedToCurrent)
      || compareCodeUnits(left.packages[0].change.name, right.packages[0].change.name);
  });
  const ordered: ChangeGroup[] = [];
  const orderedNames = new Set<PackageName>();

  while (waiting.length > 0)
  {
    const nextAt = waiting.findIndex((group) => group.neededNames.every((name) => orderedNames.has(name)));
    const [next] = waiting.splice(nextAt, 1);

    if (nextAt === -1 || next === undefined)
    {
      throw new Error('Two changes of a bisect need each other, and stand as two.');
    }

    ordered.push(next);
    next.packages.forEach(({ change }) => orderedNames.add(change.name));
  }

  return ordered;
};

// From the version the package stands at to its current one.
const listVersionsAhead = (stepped: SteppedPackage, standing: StepVersions): Version[] =>
{
  const standingVersion = standing.get(stepped.change.name);

  return stepped.versions.slice(stepped.versions.findIndex((version) => version === standingVersion));
};

// The first step that moves the package ahead, with the others of the group as near to where they stand as the resolver
// finds them; null where it finds none. A version whose search fails, such as for a document that does not load, is passed
// over too, since a version between the ends never ends the command.
const searchPackageStep = async (params: {
  inputs: BisectInputs;
  path: GroupPath;
  standing: StepVersions;
  stepped: SteppedPackage;
}): Promise<StepVersions | null> =>
{
  const { name } = params.stepped.change;
  const versionsAhead = params.path.packages.map((stepped): [PackageName, Version[]] =>
  {
    return [stepped.change.name, listVersionsAhead(stepped, params.standing)];
  });

  for (const version of listVersionsAhead(params.stepped, params.standing).slice(1))
  {
    const search = await searchBoundGraph(
      params.inputs,
      new Map([...params.path.outsideVersions, ...versionsAhead, [name, [version]]]),
    );

    if (search.success && search.value.kind === 'found')
    {
      const { lockfile } = search.value.graph;
      const foundVersions = [...params.standing].map(([otherName, standingVersion]): [PackageName, Version] =>
      {
        return [otherName, findLockedRegistryPackage(lockfile, otherName)?.version ?? standingVersion];
      });

      // The graph can lack the package itself, which stands at the version all the same.
      return new Map([...foundVersions, [name, version]]);
    }
  }

  return null;
};

const countMovedPackages = (from: StepVersions, to: StepVersions): number =>
{
  return [...to].filter(([name, version]) => from.get(name) !== version).length;
};

// Of the steps that move one of the packages ahead the one that moves the fewest, then that of the first package; null
// where the resolver finds none.
const searchNearestStep = async (params: {
  inputs: BisectInputs;
  path: GroupPath;
  standing: StepVersions;
}): Promise<StepVersions | null> =>
{
  const steps = await Promise.all(params.path.packages.map((stepped) =>
  {
    return searchPackageStep({ ...params, stepped: stepped });
  }));
  const [nearest] = steps
    .filter((step) => step !== null)
    .toSorted((left, right) => countMovedPackages(params.standing, left) - countMovedPackages(params.standing, right));

  return nearest ?? null;
};

const searchGroupSteps = async (inputs: BisectInputs, path: GroupPath): Promise<StepVersions[]> =>
{
  const current: StepVersions = new Map(path.packages.map(({ change }) => [change.name, change.tookVersion]));
  let standing: StepVersions = new Map(path.packages.map(({ change }) => [change.name, change.leftVersion]));
  const steps = [standing];

  while (countMovedPackages(standing, current) > 0)
  {
    standing = await searchNearestStep({ inputs: inputs, path: path, standing: standing }) ?? current;
    steps.push(standing);
  }

  return steps;
};

// What the group needs stands at its current version, and every other change at its start, as for its needs.
const buildGroupPath = (group: ChangeGroup, packages: SteppedPackage[]): GroupPath =>
{
  const outsideVersions = packages
    .filter((stepped) => !group.packages.includes(stepped))
    .map(({ change }): [PackageName, Version[]] =>
    {
      return [change.name, [group.neededNames.includes(change.name) ? change.tookVersion : change.leftVersion]];
    });

  return { packages: group.packages, outsideVersions: new Map(outsideVersions) };
};

const searchBisectChanges = async (inputs: BisectInputs, groups: ChangeGroup[]): Promise<BisectChange[]> =>
{
  const packages = groups.flatMap((group) => group.packages);

  return await Promise.all(groups.map(async (group): Promise<BisectChange> =>
  {
    const [first, ...further] = group.packages;
    // A package that moves alone tries each of its versions, and the search of the state tells whether a graph holds it.
    const steps: StepVersions[] = further.length === 0
      ? first.versions.map((version) => new Map([[first.change.name, version]]))
      : await searchGroupSteps(inputs, buildGroupPath(group, packages));

    return {
      lastStep: steps.length - 1,
      needs: groups.flatMap((other, i) =>
      {
        return other.packages.some(({ change }) => group.neededNames.includes(change.name)) ? [i] : [];
      }),
      packages: [first.change, ...further.map(({ change }) => change)],
      steps: steps,
    };
  }));
};

const listPassedOverVersions = (packages: SteppedPackage[], changes: BisectChange[]): LeftOutVersion[] =>
{
  const steps = changes.flatMap((change) => change.steps);

  return packages.flatMap(({ change, versions }) =>
  {
    return versions
      .filter((version) => !steps.some((step) => step.get(change.name) === version))
      .map((version): LeftOutVersion =>
      {
        return { name: change.name, version: version, reason: { kind: 'passed-over' } };
      });
  });
};

export const planBisect = async (inputs: BisectInputs): Promise<BellResult<BisectPlan>> =>
{
  const validated = await validateIntegrities(inputs);

  if (!validated.success)
  {
    return validated;
  }

  const moved = await loadMovedPackages(inputs);

  if (!moved.success)
  {
    return moved;
  }

  const base = await searchBoundGraph(
    inputs,
    new Map(moved.value.map(({ change, document }) => [change.name, listVersionsAlong(change, document)])),
  );

  if (!base.success)
  {
    return base;
  }

  const context = buildHeldContext(inputs);
  const baseLockfile = base.value.kind === 'found' ? base.value.graph.lockfile : null;
  const planned = moved.value.map((movedPackage) =>
  {
    return planMovedPackage({ context: context, moved: movedPackage, base: baseLockfile });
  });
  const packages = planned.flatMap(({ stepped }) => stepped ?? []);

  // Without a graph for the base nothing says what a package needs, and the search of the states ends at the base.
  const needsByName: BellResult<Map<PackageName, NeedsSearch>> = baseLockfile === null
    ? { success: true, value: new Map() }
    : await loadNeeds(inputs, packages);

  if (!needsByName.success)
  {
    return needsByName;
  }

  const removedStarts: BellResult<ReplacedStart[]> = baseLockfile === null
    ? { success: true, value: [] }
    : await loadRemovedStarts({ inputs: inputs, context: context, base: baseLockfile });

  if (!removedStarts.success)
  {
    return removedStarts;
  }

  const groups = orderChangeGroups(buildChangeGroups(packages, needsByName.value));
  const changes = await searchBisectChanges(inputs, groups);
  const replacedStarts = [...planned.flatMap(({ replacedStart }) => replacedStart ?? []), ...removedStarts.value];

  return {
    success: true,
    value: {
      changes: changes,
      replacedStarts: replacedStarts.toSorted((left, right) => compareCodeUnits(left.name, right.name)),
      leftOut: [...packages.flatMap(({ leftOut }) => leftOut), ...listPassedOverVersions(packages, changes)],
    },
  };
};

export const getStepVersions = (change: BisectChange, step: number | undefined): StepVersions =>
{
  const versions = change.steps[step ?? 0];

  if (versions === undefined)
  {
    throw new Error(`A change of the bisect holds no step ${step}.`);
  }

  return versions;
};

const buildStateVersions = (plan: BisectPlan, state: BisectState): VersionsByName =>
{
  return new Map(plan.changes.flatMap((change, i) =>
  {
    return [...getStepVersions(change, state[i])].map(([name, version]): [PackageName, Version[]] => [name, [version]]);
  }));
};

export const loadStateGraph = async (params: {
  inputs: BisectInputs;
  plan: BisectPlan;
  state: BisectState;
}): Promise<BellResult<StateGraphSearch>> =>
{
  if (params.plan.changes.every((change, i) => params.state[i] === change.lastStep))
  {
    return { success: true, value: { kind: 'found', lockfile: params.inputs.current } };
  }

  const search = await searchBoundGraph(params.inputs, buildStateVersions(params.plan, params.state));

  if (!search.success)
  {
    return search;
  }

  switch (search.value.kind)
  {
    case 'found':
      return { success: true, value: { kind: 'found', lockfile: search.value.graph.lockfile } };
    case 'no-graph':
    case 'gave-up':
      return { success: true, value: search.value };
  }
};

// Of each package of a change, less those the graph of the state does not hold.
export const listStateVersions = (params: {
  plan: BisectPlan;
  state: BisectState;
  // null for a state without a graph.
  lockfile: LockfileFormat2 | null;
}): BisectedVersion[] =>
{
  const { lockfile } = params;
  const versions = params.plan.changes.flatMap((change, i) =>
  {
    return [...getStepVersions(change, params.state[i])].map(([name, version]) => ({ name: name, version: version }));
  });

  return lockfile === null
    ? versions
    : versions.filter(({ name }) => findLockedRegistryPackage(lockfile, name) !== null);
};
