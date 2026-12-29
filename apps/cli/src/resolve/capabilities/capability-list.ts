import type { CapabilityFinding, InheritedCapability } from '@rattlebell/contract/capabilities';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';
import type { ProofCrate, ProofProject } from '@rattlebell/proof-system/proof-system';

import type { UncheckedPackage } from '../locked-versions.ts';
import type { PackageReadings } from './package-reads.ts';

import { computeInheritedCapabilities } from '@rattlebell/contract/capabilities';
import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { findOwnEntry } from '@rattlebell/contract/names';
import { getRootCrate } from '@rattlebell/proof-system/proof-project';

import { collectReachableNames } from '../../lib/locked-packages.ts';
import { getPackageFindings, listPackageFindings, listUnreadPackages } from './package-findings.ts';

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

// Every package below the crate, by name.
const listNamesBelow = (project: ProofProject, crate: ProofCrate): PackageName[] =>
{
  const reached = collectReachableNames({
    startNames: crate.dependencyNames,
    getNextNames: (name) => project.crates.find((candidate) => candidate.name === name)?.dependencyNames ?? [],
  });

  return [...reached.keys()].toSorted(compareCodeUnits);
};

const findPackageSource = (lockfile: LockfileFormat2, name: PackageName): ListedPackage['source'] =>
{
  return findOwnEntry(lockfile.packages, name)?.source ?? 'project';
};

export const buildCapabilitiesResult = (params: {
  // With every package of the installed project, itself the last.
  project: ProofProject;
  lockfile: LockfileFormat2;
  readings: PackageReadings;
  provedNames: Set<PackageName>;
  unchecked: UncheckedPackage[];
}): CapabilitiesResult =>
{
  const rootCrate = getRootCrate(params.project);
  const dependencyCrates = params.project.crates
    .filter((crate) => crate !== rootCrate)
    .toSorted((left, right) => compareCodeUnits(left.name, right.name));
  const crates = [rootCrate, ...dependencyCrates];
  const findings = listPackageFindings(params.readings, params.provedNames);

  return {
    projectName: rootCrate.name,
    packages: crates.map((crate): ListedPackage =>
    {
      const below = listNamesBelow(params.project, crate).map((name) =>
      {
        return { name: name, capabilities: getPackageFindings(findings, name) };
      });

      return {
        name: crate.name,
        version: crate.version,
        source: findPackageSource(params.lockfile, crate.name),
        own: getPackageFindings(findings, crate.name),
        throughDependencies: computeInheritedCapabilities(below),
      };
    }),
    unread: listUnreadPackages(params.readings, crates.map((crate) => crate.name)),
    unchecked: params.unchecked,
  };
};
