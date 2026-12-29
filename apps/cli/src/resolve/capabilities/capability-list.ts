import type { CapabilityFinding, InheritedCapability } from '@rattlebell/contract/capabilities';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';
import type { ProofProject } from '@rattlebell/proof-system/proof-system';

import type { UncheckedPackage } from '../locked-versions.ts';
import type { PackageReadings } from './package-reads.ts';

export type ListedPackage = {
  name: PackageName;
  version: Version;
  // project is the one the command runs in, path another package of a folder.
  source: 'project' | 'registry' | 'path';
  // One for each capability, in the order of the contract, as throughDependencies.
  own: CapabilityFinding[];
  throughDependencies: InheritedCapability[];
};

export type CapabilitiesResult = {
  projectName: PackageName;
  // The project first, then the others by name.
  packages: ListedPackage[];
  // Those the compiler did not read, whose capabilities are unknown.
  unread: UncheckedPackage[];
  // Those whose document did not load, so nobody knows whether the registry accepted them.
  unchecked: UncheckedPackage[];
};

export const buildCapabilitiesResult = (_params: {
  // With every package of the installed project, itself the last.
  project: ProofProject;
  lockfile: LockfileFormat2;
  readings: PackageReadings;
  provedNames: Set<PackageName>;
  unchecked: UncheckedPackage[];
}): CapabilitiesResult =>
{
  throw new Error('Not built yet.');
};
