import type { CapabilityFinding, CapabilityGain } from '@rattlebell/contract/capabilities';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import type { UncheckedPackage } from '../locked-versions.ts';
import type { PackageFindings } from './package-findings.ts';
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

// The field capabilities of the --json results of bell add and bell update.
export type CapabilityReview = {
  gained: GainedPackage[];
  // Those the compiler did not read, of which nobody knows whether they gained something.
  unread: UncheckedPackage[];
};

export type ReviewedGraph = {
  packages: LockfileFormat2['packages'];
  readings: PackageReadings;
  provedNames: Set<PackageName>;
};

const getRegistryVersion = (graph: ReviewedGraph, name: PackageName): Version =>
{
  const version = findRegistryVersion(findOwnEntry(graph.packages, name));

  if (version === null)
  {
    throw new Error(`A review takes registry packages alone, and ${name} is none.`);
  }

  return version;
};

// null where the project took no version of the registry before: what stood at a path was another package.
const findPreviousFindings = (params: {
  previousVersion: Version | null;
  findings: PackageFindings;
  name: PackageName;
}): CapabilityFinding[] | null =>
{
  return params.previousVersion === null ? null : getPackageFindings(params.findings, params.name);
};

export const buildCapabilityReview = (params: {
  // As listNamesToRead gives them.
  names: PackageName[];
  previous: ReviewedGraph;
  next: ReviewedGraph;
}): CapabilityReview =>
{
  const previousFindings = listPackageFindings(params.previous.readings, params.previous.provedNames);
  const nextFindings = listPackageFindings(params.next.readings, params.next.provedNames);
  const unread = listUnreadPackages(params.next.readings, params.names);
  const unreadNames = new Set(unread.map((entry) => entry.name));
  const readNames = params.names.filter((name) => !unreadNames.has(name));

  return {
    gained: readNames.flatMap((name): GainedPackage[] =>
    {
      const previousEntry = findOwnEntry(params.previous.packages, name);
      const previousVersion = findRegistryVersion(previousEntry);
      const gains = listCapabilityGains(
        findPreviousFindings({ previousVersion: previousVersion, findings: previousFindings, name: name }),
        getPackageFindings(nextFindings, name),
      );

      return gains.length === 0 ? [] : [{
        name: name,
        previousVersion: previousVersion,
        version: getRegistryVersion(params.next, name),
        isNew: previousEntry === null,
        gains: gains,
      }];
    }),
    unread: unread,
  };
};
