import type { LockedPackage, LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { ManifestDependencyLists } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';

import { findOwnEntry } from '@rattlebell/contract/names';

import { collectNamesReachableFromManifest } from './locked-packages.ts';

export type DependencyChainLink = {
  name: PackageName;
  locked: LockedPackage;
};

// The first chain compareChains of bell why would list. Keep one predecessor per package and follow them back for the
// packages a caller asks about, so a long chain costs no copy of every prefix along it.
export const buildShortestChainFinder = (
  manifest: ManifestDependencyLists,
  packages: LockfileFormat2['packages'],
): (name: PackageName) => DependencyChainLink[] | null =>
{
  const reachedFrom = collectNamesReachableFromManifest(manifest, packages);

  return (name) =>
  {
    const chain: DependencyChainLink[] = [];
    let current: PackageName | null = name;

    while (current !== null)
    {
      const locked = findOwnEntry(packages, current);
      const previous = reachedFrom.get(current);

      if (locked === null || previous === undefined)
      {
        return null;
      }

      chain.push({ name: current, locked: locked });
      current = previous;
    }

    return chain.reverse();
  };
};
