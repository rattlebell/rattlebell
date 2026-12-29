import type { CapabilityFinding } from '@rattlebell/contract/capabilities';
import type { PackageName } from '@rattlebell/contract/names';

import type { PackageReadings } from './package-reads.ts';

// Of each package of the readings, an unread one included.
export const listPackageFindings = (
  _readings: PackageReadings,
  _provedNames: Set<PackageName>,
): Map<PackageName, CapabilityFinding[]> =>
{
  throw new Error('Not built yet.');
};
