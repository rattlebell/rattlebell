import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { PackageName } from '@rattlebell/contract/names';
import type { PackageDocument } from '@rattlebell/contract/package-document';
import type { Version } from '@rattlebell/contract/versions';
import type { RangeRequirement } from '@rattlebell/resolver/search';

import { findLockedRegistryPackage } from '@rattlebell/contract/lockfile';
import { compareVersions, isVersionSatisfying } from '@rattlebell/contract/versions';
import { findListedVersion } from '@rattlebell/resolver/version-refusals';

import type { CallOptions } from '../../lib/shell-arguments.ts';
import type { AffectedVersion } from '../locked-versions.ts';
import type { ReviewedPackage } from './contract-review.ts';

import { formatUpdateCommand } from '../../lib/dependency-lists.ts';
import { collectReachableNames, listLockedRegistryVersions } from '../../lib/locked-packages.ts';
import { listVersionsBetween } from '../../lib/versions-between.ts';
import { listReachingAdvisories } from '../locked-versions.ts';
import { listExcludingRequirements } from '../resolution-errors.ts';
import { isPreviousVersionMissing } from './contract-review.ts';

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
  // Takes heldBackVersion once the update ran.
  updateCommand: string;
};

export type ResolvedGraph = {
  lockfile: LockfileFormat2;
  // Every range on a package of the graph.
  requirements: RangeRequirement[];
};

type HeldBackMove = Pick<HeldBackPackage, 'name' | 'lockedVersion' | 'tookVersion' | 'heldBackVersion'>;

const findHiddenVersion = (
  hidden: ReviewedPackage[],
  name: PackageName,
  version: Version,
): ReviewedPackage | null =>
{
  return hidden.find((reviewed) =>
  {
    return reviewed.name === name
      && (reviewed.version === version || (isPreviousVersionMissing(reviewed) && reviewed.previousVersion !== version));
  }) ?? null;
};

const isHeldBackMove = (move: HeldBackMove, hidden: ReviewedPackage[]): boolean =>
{
  if (compareVersions(move.tookVersion, move.heldBackVersion) < 0)
  {
    return true;
  }

  // A package that only follows another one to an older version loses nothing where it stays.
  return compareVersions(move.heldBackVersion, move.lockedVersion) < 0
    && move.tookVersion !== move.heldBackVersion
    && findHiddenVersion(hidden, move.name, move.heldBackVersion) !== null;
};

const listHeldBackMoves = (params: {
  previous: LockfileFormat2;
  unrestricted: ResolvedGraph;
  plan: ResolvedGraph;
  hidden: ReviewedPackage[];
}): HeldBackMove[] =>
{
  return listLockedRegistryVersions(params.plan.lockfile).flatMap(({ name, version }): HeldBackMove[] =>
  {
    const locked = findLockedRegistryPackage(params.previous, name);
    const unrestricted = findLockedRegistryPackage(params.unrestricted.lockfile, name);

    if (locked === null || unrestricted === null)
    {
      return [];
    }

    const move: HeldBackMove = {
      name: name,
      lockedVersion: locked.version,
      tookVersion: version,
      heldBackVersion: unrestricted.version,
    };

    return isHeldBackMove(move, params.hidden) ? [move] : [];
  });
};

// The packages whose versions of the plan stand in the way of the version the package has in the unrestricted graph.
const listNamesInTheWay = (params: {
  name: PackageName;
  unrestricted: ResolvedGraph;
  plan: ResolvedGraph;
}): PackageName[] =>
{
  const { name, unrestricted, plan } = params;
  const version = findLockedRegistryPackage(unrestricted.lockfile, name)?.version ?? null;
  // Where the unrestricted graph lacks the package, each of its dependents has to stop asking for it.
  const excluding = version === null
    ? plan.requirements.filter((requirement) => requirement.name === name)
    : listExcludingRequirements({ name: name, version: version, requirements: plan.requirements });
  const dependents = excluding.flatMap(({ requester }) => requester.kind === 'registry' ? [requester.name] : []);
  const unmetDependencies = unrestricted.requirements.filter((requirement) =>
  {
    if (requirement.requester.kind !== 'registry' || requirement.requester.name !== name)
    {
      return false;
    }

    const planned = findLockedRegistryPackage(plan.lockfile, requirement.name);

    return planned === null || !isVersionSatisfying(planned.version, requirement.range);
  });

  return [...dependents, ...unmetDependencies.map((requirement) => requirement.name)];
};

// Why the package stays behind; a version of its own that was left out tells more than one of another package.
const listCauses = (params: {
  move: HeldBackMove;
  // The package first.
  movingNames: PackageName[];
  unrestricted: ResolvedGraph;
  hidden: ReviewedPackage[];
}): Pick<HeldBackPackage, 'causes' | 'isCauseKnown'> =>
{
  const { move, hidden } = params;
  const ownCause = findHiddenVersion(hidden, move.name, move.heldBackVersion);

  if (ownCause !== null)
  {
    const between = listVersionsBetween(
      hidden.filter((reviewed) => reviewed.name === move.name && reviewed !== ownCause),
      { from: move.heldBackVersion, to: move.tookVersion },
    );

    return { causes: [ownCause, ...between], isCauseKnown: true };
  }

  const furtherCauses = params.movingNames.flatMap((name) =>
  {
    const version = findLockedRegistryPackage(params.unrestricted.lockfile, name)?.version ?? null;

    return version === null ? [] : findHiddenVersion(hidden, name, version) ?? [];
  });
  // Where no range tells, as with a combination the platform accepted, any version left out can be the cause.
  const [firstCause, ...otherCauses] = furtherCauses.length === 0 ? hidden : furtherCauses;

  if (firstCause === undefined)
  {
    throw new Error(`The plan holds ${move.name} back, and no version was left out.`);
  }

  return { causes: [firstCause, ...otherCauses], isCauseKnown: furtherCauses.length > 0 };
};

const listFixedAdvisories = (move: HeldBackMove, document: PackageDocument | null): AffectedVersion[] =>
{
  if (document === null)
  {
    return [];
  }

  const listAdvisories = (version: Version): AffectedVersion[] =>
  {
    return listReachingAdvisories({
      name: move.name,
      version: version,
      listed: findListedVersion(document, version),
    });
  };
  const remainingIds = new Set(listAdvisories(move.heldBackVersion).map(({ advisory }) => advisory.id));

  return listAdvisories(move.tookVersion).filter(({ advisory }) => !remainingIds.has(advisory.id));
};

// By name.
export const listHeldBackPackages = (params: {
  // The lockfile before the update; null for a project without one, which holds nothing back.
  previous: LockfileFormat2 | null;
  // What the update takes without the option.
  unrestricted: ResolvedGraph;
  plan: ResolvedGraph;
  // The versions left out, and one entry for all of a package whose locked one could not be compared.
  hidden: ReviewedPackage[];
  documents: Map<PackageName, PackageDocument>;
  // Those of the call that the command to take a version anyway repeats.
  updateOptions: Omit<CallOptions, 'registry'>;
  // The value of --registry a call needs, null for none.
  registry: string | null;
}): HeldBackPackage[] =>
{
  const { previous, unrestricted, plan, hidden } = params;

  if (previous === null)
  {
    return [];
  }

  return listHeldBackMoves({ previous: previous, unrestricted: unrestricted, plan: plan, hidden: hidden }).map((move) =>
  {
    const movingNames = [
      ...collectReachableNames({
        startNames: [move.name],
        getNextNames: (name) => listNamesInTheWay({ name: name, unrestricted: unrestricted, plan: plan }),
      }).keys(),
    ];

    return {
      ...move,
      ...listCauses({ move: move, movingNames: movingNames, unrestricted: unrestricted, hidden: hidden }),
      fixedAdvisories: listFixedAdvisories(move, params.documents.get(move.name) ?? null),
      updateCommand: formatUpdateCommand({
        options: params.updateOptions,
        registry: params.registry,
        // bell update refuses a name the lockfile lacks.
        names: movingNames.filter((name) => findLockedRegistryPackage(plan.lockfile, name) !== null),
      }),
    };
  });
};
