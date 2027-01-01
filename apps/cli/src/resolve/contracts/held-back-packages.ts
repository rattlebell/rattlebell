import type { DependencyCombination } from '@rattlebell/contract/checks';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { ManifestDependencyLists } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { PackageDocument } from '@rattlebell/contract/package-document';
import type { Version } from '@rattlebell/contract/versions';
import type { VersionGraph } from '@rattlebell/resolver/search';
import type { IsVersionHidden } from '@rattlebell/resolver/version-refusals';

import { findOwnEntry } from '@rattlebell/contract/names';
import { listAdvisoriesLeftBehind, listCountingCombinations } from '@rattlebell/contract/package-document';
import { compareVersions, isVersionSatisfying } from '@rattlebell/contract/versions';
import { collectReachableNames } from '@rattlebell/proof-system/crate/graph';
import { getOrBuildValue } from '@rattlebell/resolver/get-or-build-value';
import { listAgreeingCombinations, listContradictedVersions, listRequesterNames } from '@rattlebell/resolver/search';
import { findListedVersion, isVersionWaived } from '@rattlebell/resolver/version-refusals';

import type { AffectedVersion } from '../locked-versions.ts';
import type { Resolution } from '../resolve.ts';
import type { ReviewedPackage } from './contract-review.ts';

import { findLockedVersion, listLockedRegistryVersions } from '../../lib/locked-packages.ts';
import { listVersionsBetween } from '../../lib/versions-between.ts';
import { buildLockedGraph } from '../locked-versions.ts';
import { listExcludingRequirements } from '../resolution-errors.ts';
import { isVersionLeftOut } from './contract-review.ts';

// A locked package --no-weaker-contracts keeps from the version the update would take: a newer one, or an older one, such
// as off a yanked version.
export type HeldBackPackage = {
  name: PackageName;
  lockedVersion: Version;
  tookVersion: Version;
  // The one the update takes without the option.
  heldBackVersion: Version;
  // The versions left out that keep it back, each compared with its locked one: its own, or those of the packages that
  // have to move with it. One entry stands for every version of a package whose locked one could not be compared.
  causes: [ReviewedPackage, ...ReviewedPackage[]];
  // false where no rule of the resolver tells which version keeps it back; causes then holds every version left out.
  isCauseKnown: boolean;
  // Those the version held back rids the project of, each beside the locked version it reaches, which can be one of
  // another package that this version drops or moves.
  fixedAdvisories: AffectedVersion[];
  // Takes heldBackVersion, as a resolution showed.
  updateCommand: string;
  // The project it takes the version on: the one the update leaves, or the one from before it.
  updateCommandProject: 'updated' | 'previous';
};

// The names a call of bell update releases; null for one without names, which releases every package.
export type ReleasedNames = PackageName[] | null;

export type HeldBackPackageToTake = {
  heldBack: Omit<HeldBackPackage, 'updateCommand' | 'updateCommandProject'>;
  // The calls that may take the version on the project the update leaves, in the order to try them. Only a resolution
  // tells whether one does.
  callsToTry: ReleasedNames[];
};

export type ResolvedGraph = Pick<Resolution, 'lockfile' | 'requirements'>;

type HeldBackMove = Pick<HeldBackPackage, 'name' | 'lockedVersion' | 'tookVersion' | 'heldBackVersion'>;

type UpdateGraphs = {
  // What the update takes without the option.
  unrestricted: ResolvedGraph;
  plan: ResolvedGraph;
  // The manifest of the project, whose entries alone waive the platform rule.
  root: ManifestDependencyLists;
  // Of each registry package of both graphs.
  documents: Map<PackageName, PackageDocument>;
};

// A version of the unrestricted graph, held against the plan.
type WantedVersion = {
  graphs: UpdateGraphs;
  name: PackageName;
  version: Version;
};

export const findLeftOutEntry = (params: {
  leftOut: ReviewedPackage[];
  name: PackageName;
  version: Version;
}): ReviewedPackage | null =>
{
  return params.leftOut.find((reviewed) =>
  {
    return reviewed.name === params.name && isVersionLeftOut(reviewed, params.version);
  }) ?? null;
};

export const buildLeftOutPredicate = (leftOut: ReviewedPackage[]): IsVersionHidden =>
{
  return (name, version) => findLeftOutEntry({ leftOut: leftOut, name: name, version: version.version }) !== null;
};

const getDocument = (documents: UpdateGraphs['documents'], name: PackageName): PackageDocument =>
{
  const document = documents.get(name);

  if (document === undefined)
  {
    throw new Error(`Nobody loaded the document of ${name}.`);
  }

  return document;
};

const isHeldBackMove = (move: HeldBackMove, leftOut: ReviewedPackage[]): boolean =>
{
  if (compareVersions(move.tookVersion, move.heldBackVersion) < 0)
  {
    return true;
  }

  // A package that only follows another one to an older version loses nothing where it stays.
  return compareVersions(move.heldBackVersion, move.lockedVersion) < 0
    && move.tookVersion !== move.heldBackVersion
    && findLeftOutEntry({ leftOut: leftOut, name: move.name, version: move.heldBackVersion }) !== null;
};

const listHeldBackMoves = (params: {
  previous: LockfileFormat2;
  graphs: UpdateGraphs;
  leftOut: ReviewedPackage[];
}): HeldBackMove[] =>
{
  return listLockedRegistryVersions(params.graphs.plan.lockfile).flatMap(({ name, version }): HeldBackMove[] =>
  {
    const lockedVersion = findLockedVersion(params.previous, name);
    const unrestrictedVersion = findLockedVersion(params.graphs.unrestricted.lockfile, name);

    if (lockedVersion === null || unrestrictedVersion === null)
    {
      return [];
    }

    const move: HeldBackMove = {
      name: name,
      lockedVersion: lockedVersion,
      tookVersion: version,
      heldBackVersion: unrestrictedVersion,
    };

    return isHeldBackMove(move, params.leftOut) ? [move] : [];
  });
};

// Those of the registry that ask for the package itself.
const listDependents = (graph: ResolvedGraph, name: PackageName): PackageName[] =>
{
  return listRequesterNames(graph.requirements.filter((requirement) => requirement.name === name));
};

// What the version asks for in the unrestricted graph and the plan does not hold.
const listUnmetDependencies = (wanted: WantedVersion): PackageName[] =>
{
  const unmet = wanted.graphs.unrestricted.requirements.filter((requirement) =>
  {
    if (requirement.requester.kind !== 'registry' || requirement.requester.name !== wanted.name)
    {
      return false;
    }

    const plannedVersion = findLockedVersion(wanted.graphs.plan.lockfile, requirement.name);

    return plannedVersion === null || !isVersionSatisfying(plannedVersion, requirement.range);
  });

  return unmet.map((requirement) => requirement.name);
};

// Each holds every package below the version. Empty where none binds it, as for a version the root waives.
const listBindingCombinations = (wanted: WantedVersion): DependencyCombination[] =>
{
  const listed = findListedVersion(getDocument(wanted.graphs.documents, wanted.name), wanted.version);
  const compiler = wanted.graphs.plan.lockfile.toolchain?.compiler ?? null;

  if (
    listed === null
    || isVersionWaived({ root: wanted.graphs.root, compiler: compiler, name: wanted.name, version: listed })
  )
  {
    return [];
  }

  return listCountingCombinations(listed, compiler);
};

const buildVersionGraph = (graph: ResolvedGraph): VersionGraph =>
{
  return buildLockedGraph(listLockedRegistryVersions(graph.lockfile));
};

// The packages the graph holds at another version than the combination the unrestricted graph took; none where the graph
// agrees with one of the combinations.
const listContradictedNames = (params: {
  combinations: DependencyCombination[];
  graph: VersionGraph;
  unrestricted: ResolvedGraph;
}): PackageName[] =>
{
  if (listAgreeingCombinations(params.combinations, params.graph).length > 0)
  {
    return [];
  }

  const [taken] = listAgreeingCombinations(params.combinations, buildVersionGraph(params.unrestricted));
  const combination = taken ?? params.combinations[0];

  return combination === undefined
    ? []
    : listContradictedVersions(combination, params.graph).map(([name]) => name);
};

// The packages below the version that the plan holds at another version than the platform accepted it with.
const listDependenciesInTheWay = (wanted: WantedVersion): PackageName[] =>
{
  return listContradictedNames({
    combinations: listBindingCombinations(wanted),
    graph: buildVersionGraph(wanted.graphs.plan),
    unrestricted: wanted.graphs.unrestricted,
  });
};

// What keeps the version from standing below one package of the plan: that package, where the platform accepted it only
// with other versions of this one, else those that have to move for it to stay accepted.
const listNamesInTheWayBelow = (params: {
  wanted: WantedVersion;
  holder: { name: PackageName; version: Version; };
  // The plan with the wanted version in its place.
  movedPlan: VersionGraph;
}): PackageName[] =>
{
  const holding = listBindingCombinations({
    graphs: params.wanted.graphs,
    name: params.holder.name,
    version: params.holder.version,
  }).filter((combination) => findOwnEntry(combination, params.wanted.name) !== null);

  if (holding.length === 0)
  {
    return [];
  }

  const accepting = holding.filter((combination) =>
  {
    return findOwnEntry(combination, params.wanted.name) === params.wanted.version;
  });

  if (accepting.length === 0)
  {
    return [params.holder.name];
  }

  return listContradictedNames({
    combinations: accepting,
    graph: params.movedPlan,
    unrestricted: params.wanted.graphs.unrestricted,
  });
};

const listHoldersInTheWay = (wanted: WantedVersion): PackageName[] =>
{
  const movedPlan = buildVersionGraph(wanted.graphs.plan).set(wanted.name, { version: { version: wanted.version } });

  return listLockedRegistryVersions(wanted.graphs.plan.lockfile).flatMap((holder) =>
  {
    return listNamesInTheWayBelow({ wanted: wanted, holder: holder, movedPlan: movedPlan });
  });
};

// The packages whose versions of the plan stand in the way of the version the package has in the unrestricted graph, by
// a range or by what the platform accepted together.
const listNamesInTheWay = (graphs: UpdateGraphs, name: PackageName): PackageName[] =>
{
  const version = findLockedVersion(graphs.unrestricted.lockfile, name);

  // Where the unrestricted graph lacks the package, each of its dependents has to stop asking for it.
  if (version === null)
  {
    return listDependents(graphs.plan, name);
  }

  const wanted: WantedVersion = { graphs: graphs, name: name, version: version };

  return [
    ...listRequesterNames(
      listExcludingRequirements({ name: name, version: version, requirements: graphs.plan.requirements }),
    ),
    ...listUnmetDependencies(wanted),
    ...listDependenciesInTheWay(wanted),
    ...listHoldersInTheWay(wanted),
  ];
};

// Why the package stays behind; a version of its own that was left out tells more than one of another package.
const listCauses = (params: {
  move: HeldBackMove;
  // The package first.
  movingNames: PackageName[];
  unrestricted: ResolvedGraph;
  leftOut: ReviewedPackage[];
}): Pick<HeldBackPackage, 'causes' | 'isCauseKnown'> =>
{
  const ownCause = findLeftOutEntry({
    leftOut: params.leftOut,
    name: params.move.name,
    version: params.move.heldBackVersion,
  });

  if (ownCause !== null)
  {
    const between = listVersionsBetween(
      params.leftOut.filter((reviewed) => reviewed.name === params.move.name && reviewed !== ownCause),
      { from: params.move.heldBackVersion, to: params.move.tookVersion },
    );

    return { causes: [ownCause, ...between], isCauseKnown: true };
  }

  const furtherCauses = params.movingNames.flatMap((name) =>
  {
    const version = findLockedVersion(params.unrestricted.lockfile, name);

    return version === null ? [] : findLeftOutEntry({ leftOut: params.leftOut, name: name, version: version }) ?? [];
  });
  // The two graphs differ by the versions left out alone. So where neither a range nor an accepted combination leads to
  // one, as where the search gave up on the newer version, each of them can be the cause.
  const [firstCause, ...otherCauses] = furtherCauses.length === 0 ? params.leftOut : furtherCauses;

  if (firstCause === undefined)
  {
    throw new Error(`The plan holds ${params.move.name} back, and no version was left out.`);
  }

  return { causes: [firstCause, ...otherCauses], isCauseKnown: furtherCauses.length > 0 };
};

// Each advisory that reaches a version of the plan and that the unrestricted graph is rid of, since it lacks the package
// or holds it at a version the advisory does not reach.
const listFixedAdvisories = (graphs: UpdateGraphs): AffectedVersion[] =>
{
  return listLockedRegistryVersions(graphs.plan.lockfile).flatMap(({ name, version }) =>
  {
    const document = getDocument(graphs.documents, name);
    const unrestrictedVersion = findLockedVersion(graphs.unrestricted.lockfile, name);
    const leftBehind = listAdvisoriesLeftBehind(
      findListedVersion(document, version),
      unrestrictedVersion === null ? null : findListedVersion(document, unrestrictedVersion),
    );

    return leftBehind.map((advisory): AffectedVersion => ({ name: name, version: version, advisory: advisory }));
  });
};

// First the packages that have to move. Then those above the package too, since one the call does not name can give way
// to an older version for a newer one of the package. Then every package. No two calls release the same packages.
const listCallsToTry = (params: {
  graphs: UpdateGraphs;
  name: PackageName;
  // The package first.
  movingNames: PackageName[];
}): ReleasedNames[] =>
{
  const plannedNames = listLockedRegistryVersions(params.graphs.plan.lockfile).map(({ name }) => name);
  // bell update refuses a name the lockfile lacks.
  const keepPlannedNames = (names: PackageName[]): PackageName[] =>
  {
    return [...new Set(names)].filter((name) => plannedNames.includes(name));
  };
  const dependents = collectReachableNames({
    startNames: [params.name],
    getNextNames: (name) => listDependents(params.graphs.unrestricted, name),
  });
  const movingNames = keepPlannedNames(params.movingNames);
  const widerNames = keepPlannedNames([...params.movingNames, ...dependents.keys()]);
  const namedCalls = widerNames.length === movingNames.length ? [movingNames] : [movingNames, widerNames];

  return widerNames.length === plannedNames.length ? namedCalls : [...namedCalls, null];
};

// By name.
export const listHeldBackPackages = (
  params: UpdateGraphs & {
    // The lockfile before the update; null for a project without one, which holds nothing back.
    previous: LockfileFormat2 | null;
    // The versions left out, and one entry for all of a package whose locked one could not be compared.
    leftOut: ReviewedPackage[];
  },
): HeldBackPackageToTake[] =>
{
  if (params.previous === null)
  {
    return [];
  }

  const moves = listHeldBackMoves({ previous: params.previous, graphs: params, leftOut: params.leftOut });
  const heldBackNames = new Set(moves.map((move) => move.name));
  // Many walks cross the same packages, and each step reads the whole plan.
  const namesInTheWay = new Map<PackageName, PackageName[]>();
  const listMovingNames = (startName: PackageName): PackageName[] =>
  {
    const reached = collectReachableNames({
      startNames: [startName],
      getNextNames: (name) => getOrBuildValue(namesInTheWay, name, () => listNamesInTheWay(params, name)),
    });

    return [...reached.keys()];
  };
  // The walk starts at the package itself and goes on to the nearest ones, so the first name held back is the one whose
  // version fixes the advisory. null where it reaches none.
  const fixedAdvisories = listFixedAdvisories(params).map((affected) =>
  {
    const fixingName = listMovingNames(affected.name).find((name) => heldBackNames.has(name)) ?? null;

    return { affected: affected, fixingName: fixingName };
  });

  return moves.map((move) =>
  {
    const movingNames = listMovingNames(move.name);
    const cause = listCauses({
      move: move,
      movingNames: movingNames,
      unrestricted: params.unrestricted,
      leftOut: params.leftOut,
    });

    return {
      heldBack: {
        ...move,
        ...cause,
        // One that no walk ties to a package stands at each, so the report never keeps it silent.
        fixedAdvisories: fixedAdvisories
          .filter(({ fixingName }) => fixingName === null || fixingName === move.name)
          .map(({ affected }) => affected),
      },
      callsToTry: listCallsToTry({
        graphs: params,
        name: move.name,
        // Where nothing tells the cause, the package of every version left out can have to move.
        movingNames: [...movingNames, ...cause.causes.map((reviewed) => reviewed.name)],
      }),
    };
  });
};
