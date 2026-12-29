import type { CapabilityGain } from '@rattlebell/contract/capabilities';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import type { UncheckedPackage } from '../locked-versions.ts';
import type { PackageReadings } from './package-reads.ts';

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

export const buildCapabilityReview = (_params: {
  // As listNamesToRead gives them.
  names: PackageName[];
  previous: ReviewedGraph;
  next: ReviewedGraph;
}): CapabilityReview =>
{
  throw new Error('Not built yet.');
};
