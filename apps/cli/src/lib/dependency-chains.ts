import type { LockedPackage, LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { ManifestDependencyLists } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';

import { findOwnEntry, formatPackageDisplayName } from '@rattlebell/contract/names';

import { collectNamesReachableFromManifest, formatLockedPackage } from './locked-packages.ts';

export type DependencyChainLink = {
  name: PackageName;
  locked: LockedPackage;
};

export const formatDependencyChainLink = (link: DependencyChainLink): string =>
{
  return `${formatPackageDisplayName(link.name)} ${formatLockedPackage(link.locked)}`;
};

// The shortest chain to each locked package the direct dependencies reach, the first by name among equals.
export const collectShortestChains = (
  manifest: ManifestDependencyLists,
  packages: LockfileFormat2['packages'],
): Map<PackageName, DependencyChainLink[]> =>
{
  const chains = new Map<PackageName, DependencyChainLink[]>();

  // Breadth-first, so the chain of the name that reached a package stands before the package takes its turn.
  for (const [name, reachedFromName] of collectNamesReachableFromManifest(manifest, packages))
  {
    const locked = findOwnEntry(packages, name);

    if (locked !== null)
    {
      const chainBefore = reachedFromName === null ? [] : chains.get(reachedFromName) ?? [];

      chains.set(name, [...chainBefore, { name: name, locked: locked }]);
    }
  }

  return chains;
};
