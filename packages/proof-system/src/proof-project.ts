import type { DependencyListName, ProjectManifest } from '@rattlebell/contract/manifest';
import type { PackageName, ProgramName } from '@rattlebell/contract/names';

import type { PackagePrograms, ProofCrate, ProofProject } from './proof-system.ts';

import { PACKAGE_PROGRAM_MAX_COUNT } from '@rattlebell/contract/limits';
import { getDirectDependencies } from '@rattlebell/contract/manifest';
import { getRootProgramName, listSortedPackageNames } from '@rattlebell/contract/names';

export type ProofPackage = {
  // As the package or the project states it in rattlebell.json.
  manifest: Pick<ProjectManifest, 'name' | 'version' | 'root' | 'proof' | DependencyListName>;
  // Absolute.
  folderPath: string;
};

type ProofProjectBuilt = {
  kind: 'built';
  project: ProofProject;
};

type ProofProjectPackageMissing = {
  kind: 'package-missing';
  name: PackageName;
  dependentName: PackageName;
};

type ProofProjectCycle = {
  kind: 'cycle';
  // From one package along its dependencies back to that same package.
  names: PackageName[];
};

type ProofProjectPackageUnreached = {
  kind: 'package-unreached';
  name: PackageName;
};

type ProofProjectFault = ProofProjectPackageMissing | ProofProjectCycle | ProofProjectPackageUnreached;

// A fault is a value, so each caller words its own error.
export type ProofProjectResult = ProofProjectBuilt | ProofProjectFault;

const programRootFileNames = ['main.rt', 'main.rs'];

const getCrateKind = (rootFilePath: string): ProofCrate['kind'] =>
{
  const rootFileName = rootFilePath.slice(rootFilePath.lastIndexOf('/') + 1);

  return programRootFileNames.includes(rootFileName) ? 'program' : 'library';
};

const buildProofCrate = (proofPackage: ProofPackage): ProofCrate =>
{
  const manifest = proofPackage.manifest;

  return {
    name: manifest.name,
    version: manifest.version,
    kind: getCrateKind(manifest.root),
    folderPath: proofPackage.folderPath,
    rootFilePath: manifest.root,
    dependencyNames: listSortedPackageNames(getDirectDependencies(manifest)),
    unprovedModules: manifest.proof?.unprovedModules ?? [],
    axioms: manifest.proof?.axioms ?? [],
  };
};

// The programs of the root, with a fault for more than a package may have, the root itself counted where it is one, and
// for one that bears the name of that root program.
const checkPrograms = (rootCrate: ProofCrate, programs: PackagePrograms): PackagePrograms =>
{
  const programCount = programs.found.length + (rootCrate.kind === 'program' ? 1 : 0);

  if (programCount > PACKAGE_PROGRAM_MAX_COUNT)
  {
    return {
      found: [],
      faults: [
        ...programs.faults,
        `the package has ${programCount} programs, and at most ${PACKAGE_PROGRAM_MAX_COUNT} are allowed`,
      ],
    };
  }

  const rootProgramName = getRootProgramName(rootCrate.name);
  const namesake = programs.found.find((program) => program.name === rootProgramName);

  if (rootCrate.kind === 'library' || namesake === undefined)
  {
    return programs;
  }

  return {
    ...programs,
    faults: [
      ...programs.faults,
      `${rootCrate.rootFilePath} and ${namesake.folderPath} are both the program ${rootProgramName}, and each needs a name of its own`,
    ],
  };
};

// Each program of the root, the one of its root file first.
export const listProgramNames = (project: ProofProject): ProgramName[] =>
{
  const rootCrate = project.crates.at(-1);
  const rootProgramNames = rootCrate?.kind === 'program' ? [getRootProgramName(rootCrate.name)] : [];

  return [...rootProgramNames, ...project.programs.found.map((program) => program.name)];
};

// Orders the packages below the root, each after those it depends on. The packages hold the root and everything below
// it, each once.
export const buildProofProject = (params: {
  rootName: PackageName;
  packages: ProofPackage[];
  // Of the root, as loadPackagePrograms of package-programs.ts reads them.
  programs: PackagePrograms;
}): ProofProjectResult =>
{
  const cratesByName = new Map(params.packages.map((proofPackage) =>
  {
    return [proofPackage.manifest.name, buildProofCrate(proofPackage)] as const;
  }));
  const rootCrate = cratesByName.get(params.rootName);

  if (rootCrate === undefined)
  {
    throw new Error(`The packages of the project do not hold its root ${params.rootName}.`);
  }

  const orderedCrates = new Map<PackageName, ProofCrate>();
  const pathNames: PackageName[] = [];

  const visitCrate = (crate: ProofCrate): ProofProjectFault | null =>
  {
    if (orderedCrates.has(crate.name))
    {
      return null;
    }

    const pathIndex = pathNames.indexOf(crate.name);

    if (pathIndex !== -1)
    {
      return { kind: 'cycle', names: [...pathNames.slice(pathIndex), crate.name] };
    }

    pathNames.push(crate.name);

    for (const dependencyName of crate.dependencyNames)
    {
      const dependency = cratesByName.get(dependencyName);

      if (dependency === undefined)
      {
        return { kind: 'package-missing', name: dependencyName, dependentName: crate.name };
      }

      const fault = visitCrate(dependency);

      if (fault !== null)
      {
        return fault;
      }
    }

    pathNames.pop();
    orderedCrates.set(crate.name, crate);

    return null;
  };

  const fault = visitCrate(rootCrate);

  if (fault !== null)
  {
    return fault;
  }

  const unreachedName = [...cratesByName.keys()].find((name) => !orderedCrates.has(name));

  if (unreachedName !== undefined)
  {
    return { kind: 'package-unreached', name: unreachedName };
  }

  return {
    kind: 'built',
    project: { crates: [...orderedCrates.values()], programs: checkPrograms(rootCrate, params.programs) },
  };
};
