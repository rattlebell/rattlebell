import type { LockedPackage, LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { ManifestDependencyLists } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { Integrity, Version } from '@rattlebell/contract/versions';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { findLockedRegistryPackage } from '@rattlebell/contract/lockfile';
import { getDirectDependencies } from '@rattlebell/contract/manifest';
import { findOwnEntry, listPackageEntries, listSortedPackageNames } from '@rattlebell/contract/names';

// A package of the registry as the lockfile pins it.
export type LockedRegistryVersion = {
  name: PackageName;
  version: Version;
  integrity: Integrity;
};

export const listLockedRegistryVersions = (lockfile: LockfileFormat2): LockedRegistryVersion[] =>
{
  return listPackageEntries(lockfile.packages).flatMap(([name, entry]): LockedRegistryVersion[] =>
  {
    if (entry.source !== 'registry')
    {
      return [];
    }

    return [{ name: name, version: entry.version, integrity: entry.integrity }];
  });
};

export const formatLockedPackage = (lockedPackage: LockedPackage): string =>
{
  switch (lockedPackage.source)
  {
    case 'registry':
      return lockedPackage.version;
    case 'path':
      return `path ${lockedPackage.path}`;
  }
};

export const findRegistryVersion = (entry: LockedPackage | null): Version | null =>
{
  if (entry === null || entry.source !== 'registry')
  {
    return null;
  }

  return entry.version;
};

export const findLockedVersion = (lockfile: LockfileFormat2 | null, name: PackageName): Version | null =>
{
  return findLockedRegistryPackage(lockfile, name)?.version ?? null;
};

export type PackageChangeMoved = {
  kind: 'moved';
  name: PackageName;
  leftVersion: Version;
  tookVersion: Version;
};

type PackageChangeAdded = {
  kind: 'added';
  name: PackageName;
  tookVersion: Version;
};

type PackageChangeRemoved = {
  kind: 'removed';
  name: PackageName;
  leftVersion: Version;
};

export type PackageChange = PackageChangeMoved | PackageChangeAdded | PackageChangeRemoved;

// A path entry holds no version, so a name that switches between the registry and a path lists no change.
const findPackageChange = (params: {
  name: PackageName;
  left: LockedPackage | null;
  took: LockedPackage | null;
}): PackageChange | null =>
{
  const leftVersion = findRegistryVersion(params.left);
  const tookVersion = findRegistryVersion(params.took);

  if (params.left === null && tookVersion !== null)
  {
    return { kind: 'added', name: params.name, tookVersion: tookVersion };
  }

  if (params.took === null && leftVersion !== null)
  {
    return { kind: 'removed', name: params.name, leftVersion: leftVersion };
  }

  if (leftVersion !== null && tookVersion !== null && leftVersion !== tookVersion)
  {
    return { kind: 'moved', name: params.name, leftVersion: leftVersion, tookVersion: tookVersion };
  }

  return null;
};

// The registry versions the packages took against the lockfile before, by name; a project without one adds each.
export const listPackageChanges = (
  previous: LockfileFormat2 | null,
  packages: LockfileFormat2['packages'],
): PackageChange[] =>
{
  const leftEntries = new Map<PackageName, LockedPackage>(
    previous === null ? [] : listPackageEntries(previous.packages),
  );
  const tookEntries = new Map<PackageName, LockedPackage>(listPackageEntries(packages));
  const names = new Set([...leftEntries.keys(), ...tookEntries.keys()]);
  const changes = [...names].toSorted().map((name) =>
  {
    return findPackageChange({ name: name, left: leftEntries.get(name) ?? null, took: tookEntries.get(name) ?? null });
  });

  return changes.filter((change): change is PackageChange => change !== null);
};

// The start names and every name the edges of getNextNames lead to from them, each with the name that reached it first,
// null for a start name. The walk goes breadth-first, so following a name back gives a shortest way to it.
export const collectReachableNames = <TName extends string>(params: {
  startNames: TName[];
  getNextNames: (name: TName) => TName[];
}): Map<TName, TName | null> =>
{
  const reachedFrom = new Map<TName, TName | null>(params.startNames.map((name) => [name, null]));

  // The iteration of a Map also visits the keys set during it, in the order they were set.
  for (const name of reachedFrom.keys())
  {
    for (const nextName of params.getNextNames(name))
    {
      if (!reachedFrom.has(nextName))
      {
        reachedFrom.set(nextName, name);
      }
    }
  }

  return reachedFrom;
};

export const collectDependents = (entries: [PackageName, LockedPackage][]): Map<PackageName, PackageName[]> =>
{
  // Walk the edges backwards without scanning the whole lockfile again at every step. Keep the order of its entries
  // for the packages that name the same dependency.
  const dependents = new Map<PackageName, PackageName[]>();

  for (const [entryName, entry] of entries)
  {
    for (const dependency of entry.dependencies)
    {
      const parents = dependents.get(dependency);

      if (parents === undefined)
      {
        dependents.set(dependency, [entryName]);
      }
      else
      {
        parents.push(entryName);
      }
    }
  }

  return dependents;
};

// The name itself and that of every locked package that reaches it, those from a path among them.
export const collectNamesLeadingTo = (packages: LockfileFormat2['packages'], name: PackageName): Set<PackageName> =>
{
  const entries = listPackageEntries(packages);

  // Where no package depends on this one, there is no walk to prepare.
  if (!entries.some(([, entry]) => entry.dependencies.includes(name)))
  {
    return new Set([name]);
  }

  const dependents = collectDependents(entries);
  const names = collectReachableNames({
    startNames: [name],
    getNextNames: (reachedName) => dependents.get(reachedName) ?? [],
  });

  return new Set(names.keys());
};

// The answer of collectReachableNames from the direct dependencies of the manifest, which also holds one the lockfile
// lacks. In code-unit order, so the name that reached a package first stands on the first of its shortest chains by name.
export const collectNamesReachableFromManifest = (
  manifest: ManifestDependencyLists,
  packages: LockfileFormat2['packages'],
): Map<PackageName, PackageName | null> =>
{
  return collectReachableNames({
    startNames: listSortedPackageNames(getDirectDependencies(manifest)),
    getNextNames: (name) =>
    {
      return (findOwnEntry(packages, name)?.dependencies ?? []).toSorted(compareCodeUnits);
    },
  });
};
