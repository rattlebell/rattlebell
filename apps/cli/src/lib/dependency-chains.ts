import type { LockedPackage, LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { PackageName } from '@rattlebell/contract/names';

import { findOwnEntry, formatPackageDisplayName } from '@rattlebell/contract/names';

import { formatLockedPackage } from './locked-packages.ts';

export type DependencyChainLink = {
  name: PackageName;
  locked: LockedPackage;
};

export const formatLink = (link: DependencyChainLink): string =>
{
  return `${formatPackageDisplayName(link.name)} ${formatLockedPackage(link.locked)}`;
};

// The chain that leads to the package in the walk of collectReachableNames from the direct dependencies of the project;
// empty for a package the walk did not reach.
export const findShortestChain = (params: {
  reachedFrom: Map<PackageName, PackageName | null>;
  packages: LockfileFormat2['packages'];
  targetName: PackageName;
}): DependencyChainLink[] =>
{
  const chain: DependencyChainLink[] = [];
  let name = params.reachedFrom.has(params.targetName) ? params.targetName : null;

  while (name !== null)
  {
    const locked = findOwnEntry(params.packages, name);

    if (locked === null)
    {
      return [];
    }

    chain.unshift({ name: name, locked: locked });
    name = params.reachedFrom.get(name) ?? null;
  }

  return chain;
};
