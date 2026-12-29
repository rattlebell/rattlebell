import type { BellResult } from '@rattlebell/contract/errors';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { PackageName } from '@rattlebell/contract/names';
import type { PackageDocument } from '@rattlebell/contract/package-document';
import type { Version } from '@rattlebell/contract/versions';
import type { CandidateContext, CombinedVersionRefusal } from '@rattlebell/resolver/version-refusals';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { findLockedRegistryPackage } from '@rattlebell/contract/lockfile';
import { compareVersions } from '@rattlebell/contract/versions';
import { VERSION_TRY_MAX_COUNT } from '@rattlebell/resolver/search';
import { buildCandidateContext, findCombinedVersionRefusal } from '@rattlebell/resolver/version-refusals';

import type { PackageChangeMoved } from '../../lib/locked-packages.ts';
import type { LoadDocument, ProjectGraphSearch, ResolutionInputs } from '../resolve.ts';
import type { BisectState, SearchedChange } from './search.ts';

import { collectReachableNames, listLockedRegistryVersions, listPackageChanges } from '../../lib/locked-packages.ts';
import { findIntegrityMismatchError } from '../resolution-errors.ts';
import { searchProjectGraph } from '../resolve.ts';

export type BisectInputs = Pick<ResolutionInputs, 'root' | 'compiler' | 'locals' | 'loadDocument' | 'now'> & {
  earlier: LockfileFormat2;
  // Of the project as it stands.
  current: LockfileFormat2;
};

// A package that moved, or several that only fit together.
export type BisectChange = SearchedChange & {
  // leftVersion is where the package starts, which a later start puts behind the version of the earlier lockfile.
  packages: [PackageChangeMoved, ...PackageChangeMoved[]];
  // The version of the first package at each step, both ends among them.
  leadVersions: Version[];
};

// A package that cannot stand at the version of the earlier lockfile today.
export type LaterStart = {
  name: PackageName;
  earlierVersion: Version;
  // The first version after it that can, up to the current one.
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

export type LeftOutReason = CombinedVersionRefusal | LeftOutReasonUnanswered;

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
  laterStarts: LaterStart[];
  // Those no state can hold, known before any proof.
  leftOut: LeftOutVersion[];
};

type StateGraphSearchFound = {
  kind: 'found';
  // For the current state the one of the project as it stands, with its toolchains; without them for every other state.
  lockfile: LockfileFormat2;
};

export type StateGraphSearch = StateGraphSearchFound | Exclude<ProjectGraphSearch, { kind: 'found'; }>;

// What a package may take in a search, in the order to try it.
type VersionsByName = Map<PackageName, Version[]>;

type MovedPackage = {
  change: PackageChangeMoved;
  document: PackageDocument;
};

// A moved package that starts below its current version.
type SteppedPackage = {
  // From its start.
  change: PackageChangeMoved;
  // From its start to its current version.
  stepVersions: Version[];
  leftOut: LeftOutVersion[];
};

type NeedsSearch = {
  neededNames: PackageName[];
  // Whether no graph was found with the package alone at its current version and what it needs.
  isTiedToCurrent: boolean;
};

type ChangeGroup = {
  packages: [SteppedPackage, ...SteppedPackage[]];
  // Outside the group, those they need in turn among them.
  neededNames: PackageName[];
  isTiedToCurrent: boolean;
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

  return await searchProjectGraph({
    root: inputs.root,
    compiler: inputs.compiler,
    locals: inputs.locals,
    loadDocument: buildHeldDocumentLoader(inputs),
    now: inputs.now,
    locked: buildHeldLockfile(inputs),
    young: { kind: 'wait' },
    targets: new Set(),
    liftedNames: new Set(),
    arrangeVersions: (versions, name) =>
    {
      const bound = boundVersions.get(name);

      return bound === undefined
        ? versions
        : bound.flatMap((version) => versions.find((candidate) => candidate.version === version) ?? []);
    },
    budget: { versionTriesLeft: VERSION_TRY_MAX_COUNT },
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

const findStartVersion = (params: {
  context: CandidateContext;
  moved: MovedPackage;
  // The graph nearest to the earlier lockfile.
  base: ProjectGraphSearch;
}): Version =>
{
  const { change, document } = params.moved;

  if (params.base.kind !== 'found')
  {
    return change.leftVersion;
  }

  // The base can lack a package that only another one brings at its current version.
  return findLockedRegistryPackage(params.base.graph.lockfile, change.name)?.version
    ?? listVersionsAlong(change, document).find((version) =>
    {
      return findCombinedVersionRefusal({
        context: params.context,
        name: change.name,
        document: document,
        version: version,
      }) === null;
    })
    ?? change.tookVersion;
};

const buildSteppedPackage = (
  context: CandidateContext,
  change: PackageChangeMoved,
  document: PackageDocument,
): SteppedPackage =>
{
  const between = listVersionsBetween(document.versions, { from: change.leftVersion, to: change.tookVersion });
  const leftOut = between.flatMap(({ version }): LeftOutVersion[] =>
  {
    const refusal = findCombinedVersionRefusal({
      context: context,
      name: change.name,
      document: document,
      version: version,
    });

    return refusal === null ? [] : [{ name: change.name, version: version, reason: refusal }];
  });
  const refusedVersions = new Set(leftOut.map(({ version }) => version));

  return {
    change: change,
    stepVersions: [
      change.leftVersion,
      ...between.map(({ version }) => version).filter((version) => !refusedVersions.has(version)),
      change.tookVersion,
    ],
    leftOut: leftOut,
  };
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

// The packages that need each other form one group. The one with the most steps leads it.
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

    const members = packages.filter(isMember);
    const lead = members.reduce((longest, member) =>
    {
      return member.stepVersions.length > longest.stepVersions.length ? member : longest;
    }, stepped);
    const memberNames = new Set(members.map((member) => member.change.name));

    return [{
      packages: [lead, ...members.filter((member) => member !== lead)],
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

const buildBisectChanges = (groups: ChangeGroup[]): BisectChange[] =>
{
  return groups.map((group): BisectChange =>
  {
    const [lead, ...others] = group.packages;

    return {
      lastStep: lead.stepVersions.length - 1,
      needs: groups.flatMap((other, i) =>
      {
        return other.packages.some(({ change }) => group.neededNames.includes(change.name)) ? [i] : [];
      }),
      packages: [lead.change, ...others.map(({ change }) => change)],
      leadVersions: lead.stepVersions,
    };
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
  const laterStarts: LaterStart[] = [];
  const packages: SteppedPackage[] = [];

  for (const { change, document } of moved.value)
  {
    const startVersion = findStartVersion({
      context: context,
      moved: { change: change, document: document },
      base: base.value,
    });

    if (startVersion !== change.leftVersion)
    {
      laterStarts.push({
        name: change.name,
        earlierVersion: change.leftVersion,
        startVersion: startVersion,
        refusal: findCombinedVersionRefusal({
          context: context,
          name: change.name,
          document: document,
          version: change.leftVersion,
        }),
      });
    }

    if (startVersion !== change.tookVersion)
    {
      packages.push(buildSteppedPackage(context, { ...change, leftVersion: startVersion }, document));
    }
  }

  // Without a graph for the base nothing says what a package needs, and the search of the states ends at the base.
  const needsByName: BellResult<Map<PackageName, NeedsSearch>> = base.value.kind === 'found'
    ? await loadNeeds(inputs, packages)
    : { success: true, value: new Map() };

  if (!needsByName.success)
  {
    return needsByName;
  }

  const groups = orderChangeGroups(buildChangeGroups(packages, needsByName.value));

  return {
    success: true,
    value: {
      changes: buildBisectChanges(groups),
      laterStarts: laterStarts,
      leftOut: groups.flatMap((group) => group.packages.flatMap((stepped) => stepped.leftOut)),
    },
  };
};

// null for a package beside the lead of its change at a step between the ends, where the resolver picks the version.
const findStepVersion = (params: {
  change: BisectChange;
  moved: PackageChangeMoved;
  step: number;
}): Version | null =>
{
  if (params.step === 0)
  {
    return params.moved.leftVersion;
  }

  if (params.step === params.change.lastStep)
  {
    return params.moved.tookVersion;
  }

  return params.moved === params.change.packages[0] ? params.change.leadVersions[params.step] ?? null : null;
};

const loadStateVersions = async (params: {
  inputs: BisectInputs;
  plan: BisectPlan;
  state: BisectState;
}): Promise<BellResult<VersionsByName>> =>
{
  const versionsByName: VersionsByName = new Map();

  for (const [i, change] of params.plan.changes.entries())
  {
    for (const moved of change.packages)
    {
      const version = findStepVersion({ change: change, moved: moved, step: params.state[i] ?? 0 });

      if (version !== null)
      {
        versionsByName.set(moved.name, [version]);

        continue;
      }

      const document = await params.inputs.loadDocument(moved.name);

      if (!document.success)
      {
        return document;
      }

      versionsByName.set(moved.name, listVersionsAlong(moved, document.value));
    }
  }

  return { success: true, value: versionsByName };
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

  const versionsByName = await loadStateVersions(params);

  if (!versionsByName.success)
  {
    return versionsByName;
  }

  const search = await searchBoundGraph(params.inputs, versionsByName.value);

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

// Of each package of a change. One the graph of the state does not hold is left out, and without a graph one whose
// version the resolver would have picked.
export const listStateVersions = (params: {
  plan: BisectPlan;
  state: BisectState;
  // null for a state without a graph.
  lockfile: LockfileFormat2 | null;
}): { name: PackageName; version: Version; }[] =>
{
  return params.plan.changes.flatMap((change, i) =>
  {
    return change.packages.flatMap((moved) =>
    {
      const version = params.lockfile === null
        ? findStepVersion({ change: change, moved: moved, step: params.state[i] ?? 0 })
        : findLockedRegistryPackage(params.lockfile, moved.name)?.version ?? null;

      return version === null ? [] : [{ name: moved.name, version: version }];
    });
  });
};
