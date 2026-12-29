import type { PackageAtVersion, PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';
import type { CombinedVersionRefusal } from '@rattlebell/resolver/version-refusals';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { compareVersions } from '@rattlebell/contract/versions';

import type { PackageChangeMoved } from '../../lib/locked-packages.ts';
import type { SearchedChange } from './search.ts';

import { collectReachableNames } from '../../lib/locked-packages.ts';

// The version of every package of a change at one step, by the name of the package.
export type StepVersions = Map<PackageName, Version>;

// A package that moved, or several that only fit together.
export type BisectChange = SearchedChange & {
  // One entry for each step, both ends among them. No package goes back from one to the next. The first one holds where
  // each package starts, which a replaced start puts behind the version of the earlier lockfile.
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

// Nobody asked about the version, since the last good graph does not hold its package.
type LeftOutReasonNotHeld = {
  kind: 'not-held';
};

export type LeftOutReason =
  | CombinedVersionRefusal
  | LeftOutReasonUnanswered
  | LeftOutReasonPassedOver
  | LeftOutReasonNotHeld;

// A version between the two ends of a change that says nothing about it.
export type LeftOutVersion = PackageAtVersion & {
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

// A moved package that does not start at its current version.
export type SteppedPackage = {
  // From its start.
  change: PackageChangeMoved;
  // From its start to its current version, without the refused ones between.
  versions: Version[];
  // The refused ones between.
  leftOut: LeftOutVersion[];
};

export type PackageNeeds = {
  neededNames: PackageName[];
  // Whether no graph was found with the package alone at its current version and what it needs.
  isTiedToCurrent: boolean;
};

export type ChangeGroup = {
  // By name.
  packages: [SteppedPackage, ...SteppedPackage[]];
  // Outside the group, those they need in turn among them.
  neededNames: PackageName[];
  isTiedToCurrent: boolean;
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

// The packages that need each other form one group.
export const buildChangeGroups = (
  packages: SteppedPackage[],
  needsByName: Map<PackageName, PackageNeeds>,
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
export const orderChangeGroups = (groups: ChangeGroup[]): ChangeGroup[] =>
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
