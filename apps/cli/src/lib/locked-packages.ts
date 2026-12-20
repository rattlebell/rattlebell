import type { LockedPackage, Lockfile } from '@rattlebell/contract/lockfile';
import type { PackageName } from '@rattlebell/contract/names';
import type { Integrity, Version } from '@rattlebell/contract/versions';

// A package of the registry as the lockfile pins it.
export type LockedRegistryVersion = {
  name: PackageName;
  version: Version;
  integrity: Integrity;
};

// Object.entries widens the keys of the record to string; the lockfile schema parsed each key as a package name.
const listLockedPackages = (lockfile: Lockfile): [PackageName, LockedPackage][] =>
{
  return Object.entries(lockfile.packages) as [PackageName, LockedPackage][];
};

export const listLockedRegistryVersions = (lockfile: Lockfile): LockedRegistryVersion[] =>
{
  return listLockedPackages(lockfile).flatMap(([name, entry]): LockedRegistryVersion[] =>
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

// The start names and every name the edges of getNextNames lead to from them, each once, so a cycle ends.
export const collectReachableNames = <TName extends string>(params: {
  startNames: TName[];
  getNextNames: (name: TName) => TName[];
}): Set<TName> =>
{
  const reachedNames = new Set<TName>();

  const reachName = (name: TName): void =>
  {
    if (reachedNames.has(name))
    {
      return;
    }

    reachedNames.add(name);

    for (const nextName of params.getNextNames(name))
    {
      reachName(nextName);
    }
  };

  for (const name of params.startNames)
  {
    reachName(name);
  }

  return reachedNames;
};
