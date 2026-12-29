import type { BellResult } from '@rattlebell/contract/errors';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { PackageAtVersion, PackageName } from '@rattlebell/contract/names';
import type { PackageDocument } from '@rattlebell/contract/package-document';
import type { Version } from '@rattlebell/contract/versions';
import type { CandidateContext, CombinedVersionRefusal } from '@rattlebell/resolver/version-refusals';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { collectEachResult } from '@rattlebell/contract/errors';
import { findLockedRegistryPackage } from '@rattlebell/contract/lockfile';
import { buildCandidateContext, findCombinedVersionRefusal } from '@rattlebell/resolver/version-refusals';

import type { PackageChangeMoved } from '../../lib/locked-packages.ts';
import type { ProjectGraphSearch, ProjectGraphSearchUnsuccessful, ResolutionInputs } from '../resolve.ts';
import type {
  BisectChange,
  BisectPlan,
  ChangeGroup,
  LeftOutVersion,
  PackageNeeds,
  ReplacedStart,
  SteppedPackage,
  StepVersions,
} from './bisect-plan.ts';
import type { BisectState } from './search.ts';

import { listLockedRegistryVersions, listPackageChanges } from '../../lib/locked-packages.ts';
import { findIntegrityMismatchError } from '../resolution-errors.ts';
import { searchWaitingGraph } from '../resolve.ts';
import { buildChangeGroups, getStepVersions, listVersionsBetween, orderChangeGroups } from './bisect-plan.ts';
import { findStateEnd } from './search.ts';

export type BisectInputs = Pick<ResolutionInputs, 'root' | 'compiler' | 'locals' | 'loadDocument' | 'now'> & {
  earlier: LockfileFormat2;
  // Of the project as it stands.
  current: LockfileFormat2;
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

type PlannedPackage = {
  // null for a package that starts at its earlier version.
  replacedStart: ReplacedStart | null;
  // null for a package that starts at its current version.
  stepped: SteppedPackage | null;
};

// The packages of a group that step along a path together, and the versions of the moved ones outside of it.
type GroupPath = {
  packages: SteppedPackage[];
  outsideVersions: VersionsByName;
};

type StepSearch = {
  // null where the resolver found none.
  step: StepVersions | null;
  // The versions whose search ended with an error, which says nothing about whether others fit beside them.
  failed: LeftOutVersion[];
};

type PlannedChange = {
  change: BisectChange;
  // Of the searches for its steps.
  failed: LeftOutVersion[];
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

// A search takes one lock for each name, and a package that moved has two.
const buildEarlierVersions = (inputs: BisectInputs): CandidateContext['yankLiftedVersions'] =>
{
  return Object.fromEntries(listLockedRegistryVersions(inputs.earlier).map(({ name, version }) => [name, version]));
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
    loadDocument: inputs.loadDocument,
    now: inputs.now,
    locked: buildHeldLockfile(inputs),
    yankLiftedVersions: buildEarlierVersions(inputs),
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
  const moved = listPackageChanges(inputs.earlier, inputs.current.packages)
    .filter((change) => change.kind === 'moved');

  return await collectEachResult(moved, async (change): Promise<BellResult<MovedPackage>> =>
  {
    const document = await inputs.loadDocument(change.name);

    return document.success ? { success: true, value: { change: change, document: document.value } } : document;
  });
};

const buildHeldContext = (inputs: BisectInputs): CandidateContext =>
{
  return buildCandidateContext({
    root: inputs.root,
    compiler: inputs.compiler,
    now: inputs.now,
    locked: buildHeldLockfile(inputs),
    yankLiftedVersions: buildEarlierVersions(inputs),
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
  const starts = listPackageChanges(params.inputs.earlier, params.inputs.current.packages).flatMap((change) =>
  {
    const startVersion = findLockedRegistryPackage(params.base, change.name)?.version ?? null;

    return change.kind !== 'removed' || startVersion === null || startVersion === change.leftVersion
      ? []
      : [{ name: change.name, earlierVersion: change.leftVersion, startVersion: startVersion }];
  });

  return await collectEachResult(starts, async (start): Promise<BellResult<ReplacedStart>> =>
  {
    const document = await params.inputs.loadDocument(start.name);

    if (!document.success)
    {
      return document;
    }

    const refusal = findCombinedVersionRefusal({
      context: params.context,
      name: start.name,
      document: document.value,
      version: start.earlierVersion,
    });

    return { success: true, value: { ...start, refusal: refusal } };
  });
};

const searchNeeds = async (params: {
  inputs: BisectInputs;
  packages: SteppedPackage[];
  name: PackageName;
}): Promise<BellResult<PackageNeeds>> =>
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
): Promise<BellResult<Map<PackageName, PackageNeeds>>> =>
{
  const needs = await collectEachResult(
    packages,
    async ({ change }): Promise<BellResult<[PackageName, PackageNeeds]>> =>
    {
      const search = await searchNeeds({ inputs: inputs, packages: packages, name: change.name });

      return search.success ? { success: true, value: [change.name, search.value] } : search;
    },
  );

  return needs.success ? { success: true, value: new Map(needs.value) } : needs;
};

// From the version the package stands at to its current one.
const listVersionsAhead = (stepped: SteppedPackage, standing: StepVersions): Version[] =>
{
  const standingVersion = standing.get(stepped.change.name);

  return stepped.versions.slice(stepped.versions.findIndex((version) => version === standingVersion));
};

// The first step that moves the package ahead, with the others of the group as near to where they stand as the resolver
// finds them. It goes on behind a version whose search fails, such as for a document that does not load, since a version
// between the ends never ends the command.
const searchPackageStep = async (params: {
  inputs: BisectInputs;
  path: GroupPath;
  standing: StepVersions;
  stepped: SteppedPackage;
}): Promise<StepSearch> =>
{
  const { name } = params.stepped.change;
  const failed: LeftOutVersion[] = [];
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

    if (!search.success)
    {
      failed.push({ name: name, version: version, reason: { kind: 'unanswered', text: search.error.message } });

      continue;
    }

    if (search.value.kind === 'found')
    {
      const { lockfile } = search.value.graph;
      const foundVersions = [...params.standing].map(([otherName, standingVersion]): [PackageName, Version] =>
      {
        return [otherName, findLockedRegistryPackage(lockfile, otherName)?.version ?? standingVersion];
      });

      // The graph can lack the package itself, which stands at the version all the same.
      return { step: new Map([...foundVersions, [name, version]]), failed: failed };
    }
  }

  return { step: null, failed: failed };
};

const countMovedPackages = (from: StepVersions, to: StepVersions): number =>
{
  return [...to].filter(([name, version]) => from.get(name) !== version).length;
};

// Of the steps that move one of the packages ahead the one that moves the fewest, then that of the first package.
const searchNearestStep = async (params: {
  inputs: BisectInputs;
  path: GroupPath;
  standing: StepVersions;
}): Promise<StepSearch> =>
{
  const searches = await Promise.all(params.path.packages.map((stepped) =>
  {
    return searchPackageStep({ ...params, stepped: stepped });
  }));
  const [nearest] = searches
    .map(({ step }) => step)
    .filter((step) => step !== null)
    .toSorted((left, right) => countMovedPackages(params.standing, left) - countMovedPackages(params.standing, right));

  return { step: nearest ?? null, failed: searches.flatMap(({ failed }) => failed) };
};

const searchGroupSteps = async (
  inputs: BisectInputs,
  path: GroupPath,
): Promise<{ steps: StepVersions[]; failed: LeftOutVersion[]; }> =>
{
  const current: StepVersions = new Map(path.packages.map(({ change }) => [change.name, change.tookVersion]));
  let standing: StepVersions = new Map(path.packages.map(({ change }) => [change.name, change.leftVersion]));
  const steps = [standing];
  const failed: LeftOutVersion[] = [];

  while (countMovedPackages(standing, current) > 0)
  {
    const search = await searchNearestStep({ inputs: inputs, path: path, standing: standing });

    standing = search.step ?? current;
    steps.push(standing);
    failed.push(...search.failed);
  }

  return { steps: steps, failed: failed };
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

const searchPlannedChanges = async (inputs: BisectInputs, groups: ChangeGroup[]): Promise<PlannedChange[]> =>
{
  const packages = groups.flatMap((group) => group.packages);

  return await Promise.all(groups.map(async (group): Promise<PlannedChange> =>
  {
    const [first, ...further] = group.packages;
    // A package that moves alone tries each of its versions, and the search of the state tells whether a graph holds it.
    const { steps, failed } = further.length === 0
      ? { steps: first.versions.map((version): StepVersions => new Map([[first.change.name, version]])), failed: [] }
      : await searchGroupSteps(inputs, buildGroupPath(group, packages));
    const needs = groups.flatMap((other, i) =>
    {
      return other.packages.some(({ change }) => group.neededNames.includes(change.name)) ? [i] : [];
    });

    return { change: { lastStep: steps.length - 1, needs: needs, steps: steps }, failed: failed };
  }));
};

// One failed search is enough to leave open whether other versions fit beside a version.
const listSteplessVersions = (packages: SteppedPackage[], planned: PlannedChange[]): LeftOutVersion[] =>
{
  const steps = planned.flatMap(({ change }) => change.steps);
  const failed = planned.flatMap((plannedChange) => plannedChange.failed);

  return packages.flatMap(({ change, versions }) =>
  {
    return versions
      .filter((version) => !steps.some((step) => step.get(change.name) === version))
      .map((version): LeftOutVersion =>
      {
        return failed.find((leftOut) => leftOut.name === change.name && leftOut.version === version)
          ?? { name: change.name, version: version, reason: { kind: 'passed-over' } };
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
  const needsByName: BellResult<Map<PackageName, PackageNeeds>> = baseLockfile === null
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
  const plannedChanges = await searchPlannedChanges(inputs, groups);
  const replacedStarts = [...planned.flatMap(({ replacedStart }) => replacedStart ?? []), ...removedStarts.value];

  return {
    success: true,
    value: {
      changes: plannedChanges.map(({ change }) => change),
      replacedStarts: replacedStarts.toSorted((left, right) => compareCodeUnits(left.name, right.name)),
      leftOut: [...packages.flatMap(({ leftOut }) => leftOut), ...listSteplessVersions(packages, plannedChanges)],
    },
  };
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
  if (findStateEnd(params.plan.changes, params.state) === 'current')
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

const isHeldAtOneVersion = (inputs: BisectInputs, name: PackageName): boolean =>
{
  const earlierPackage = findLockedRegistryPackage(inputs.earlier, name);
  const currentPackage = findLockedRegistryPackage(inputs.current, name);

  return earlierPackage !== null && currentPackage !== null && earlierPackage.version === currentPackage.version;
};

// The packages of the changes that the graph holds, in the order of the plan, then each further one of the registry that
// it holds, by name, less those that both lockfiles hold at one version, which stand there in every state. Without a
// graph the packages of the changes alone, and none for a plan without a change, whose only state is the project itself.
export const listStateVersions = (params: {
  inputs: BisectInputs;
  plan: BisectPlan;
  state: BisectState;
  // null for a state without a graph.
  lockfile: LockfileFormat2 | null;
}): PackageAtVersion[] =>
{
  const { lockfile } = params;
  const plannedVersions = params.plan.changes.flatMap((change, i) =>
  {
    return [...getStepVersions(change, params.state[i])].map(([name, version]) => ({ name: name, version: version }));
  });

  if (lockfile === null || plannedVersions.length === 0)
  {
    return plannedVersions;
  }

  const plannedNames = new Set(plannedVersions.map(({ name }) => name));
  const furtherVersions = listLockedRegistryVersions(lockfile)
    .filter(({ name }) => !plannedNames.has(name) && !isHeldAtOneVersion(params.inputs, name))
    .map(({ name, version }) => ({ name: name, version: version }))
    .toSorted((left, right) => compareCodeUnits(left.name, right.name));

  return [
    ...plannedVersions.filter(({ name }) => findLockedRegistryPackage(lockfile, name) !== null),
    ...furtherVersions,
  ];
};
