import type { CapabilityGain } from '@rattlebell/contract/capabilities';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import type { LockedRegistryVersion } from '../../lib/locked-packages.ts';
import type { UnansweredPackage } from '../locked-versions.ts';
import type { PackageReadings } from './package-reads.ts';

import { listCapabilityGains } from '@rattlebell/contract/capabilities';
import { findOwnEntry } from '@rattlebell/contract/names';

import { findRegistryVersion } from '../../lib/locked-packages.ts';
import { getPackageFindings, listPackageFindings, listUnreadPackages } from './package-findings.ts';

export type GainedPackage = {
  name: PackageName;
  // null for a package the project did not hold before, or held from a path.
  previousVersion: Version | null;
  version: Version;
  // Whether the project did not hold it before, which tells the two apart.
  isNew: boolean;
  // At least one.
  gains: CapabilityGain[];
};

// The field capabilities of the --json results of bell add and bell update, and of the fix of bell audit.
export type CapabilityReview = {
  gained: GainedPackage[];
  // Those the compiler did not read, of which nobody knows whether they gained something.
  unread: UnansweredPackage[];
};

// Of a change that leaves no package of the registry to read.
export const emptyCapabilityReview: CapabilityReview = { gained: [], unread: [] };

export type ReviewedGraph = {
  // Of registry packages alone: what stood at a path was another package.
  readings: PackageReadings;
  provedNames: Set<PackageName>;
};

export const buildCapabilityReview = (params: {
  // As listVersionsToRead gives them.
  versions: LockedRegistryVersion[];
  previous: ReviewedGraph & { packages: LockfileFormat2['packages']; };
  next: ReviewedGraph;
}): CapabilityReview =>
{
  const previousFindings = listPackageFindings(params.previous.readings, params.previous.provedNames);
  const nextFindings = listPackageFindings(params.next.readings, params.next.provedNames);
  const unread = listUnreadPackages(params.next.readings, params.versions.map((locked) => locked.name));
  const unreadNames = new Set(unread.map((entry) => entry.name));
  const readVersions = params.versions.filter((locked) => !unreadNames.has(locked.name));

  return {
    gained: readVersions.flatMap((locked): GainedPackage[] =>
    {
      const previousEntry = findOwnEntry(params.previous.packages, locked.name);
      const gains = listCapabilityGains(
        previousFindings.get(locked.name) ?? null,
        getPackageFindings(nextFindings, locked.name),
      );

      return gains.length === 0 ? [] : [{
        name: locked.name,
        previousVersion: findRegistryVersion(previousEntry),
        version: locked.version,
        isNew: previousEntry === null,
        gains: gains,
      }];
    }),
    unread: unread,
  };
};
