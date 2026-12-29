import type { CapabilityFinding } from '@rattlebell/contract/capabilities';
import type { PackageName } from '@rattlebell/contract/names';

import type { UnansweredPackage } from '../locked-versions.ts';
import type { PackageReadings } from './package-reads.ts';

import { computePackageCapabilities } from '@rattlebell/contract/capabilities';

export type PackageFindings = Map<PackageName, CapabilityFinding[]>;

// Of each package of the readings, an unread one included.
export const listPackageFindings = (readings: PackageReadings, provedNames: Set<PackageName>): PackageFindings =>
{
  return new Map([...readings].map(([name, reading]) =>
  {
    const findings = computePackageCapabilities({
      reading: reading.success ? reading.value : null,
      isProved: provedNames.has(name),
    });

    return [name, findings] as const;
  }));
};

// Of a package the readings were asked for.
export const getPackageFindings = (findings: PackageFindings, name: PackageName): CapabilityFinding[] =>
{
  const packageFindings = findings.get(name);

  if (packageFindings === undefined)
  {
    throw new Error(`Nobody asked for the capabilities of ${name}.`);
  }

  return packageFindings;
};

// In the order of the names.
export const listUnreadPackages = (readings: PackageReadings, names: PackageName[]): UnansweredPackage[] =>
{
  return names.flatMap((name): UnansweredPackage[] =>
  {
    const reading = readings.get(name);

    return reading === undefined || reading.success ? [] : [{ name: name, error: reading.error }];
  });
};
