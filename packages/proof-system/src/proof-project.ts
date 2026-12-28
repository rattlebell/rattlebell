import type { DependencyListName, ProjectManifest } from '@rattlebell/contract/manifest';
import type { PackageName, ProgramName } from '@rattlebell/contract/names';

import type { PackageEntries, PackagePrograms, ProofCrate, ProofProject, SourceError } from './proof-system.ts';

import { getFileName } from '@rattlebell/contract/file-name';
import { PACKAGE_PROGRAM_MAX_COUNT } from '@rattlebell/contract/limits';
import { getDirectDependencies } from '@rattlebell/contract/manifest';
import { getRootProgramName, listSortedPackageNames } from '@rattlebell/contract/names';

import { CODE_FOLDER_NAME } from './source-folders.ts';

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

// The name a new project takes stands first.
export const crateRootFileNames: Record<ProofCrate['kind'], [string, ...string[]]> = {
  library: ['lib.rt', 'lib.rs'],
  program: ['main.rt', 'main.rs'],
};

// Relative to the folder of the crate.
export const listCrateRootFilePaths = (kind: ProofCrate['kind']): string[] =>
{
  return crateRootFileNames[kind].map((fileName) => `${CODE_FOLDER_NAME}/${fileName}`);
};

// Every root file the tools of Rattle take, those of a library first.
export const crateRootFilePaths = [...listCrateRootFilePaths('library'), ...listCrateRootFilePaths('program')];

// By the name of the file alone, so a root in another folder, such as app/main.rt, is a program too.
export const getCrateKind = (rootFilePath: string): ProofCrate['kind'] =>
{
  return crateRootFileNames.program.includes(getFileName(rootFilePath)) ? 'program' : 'library';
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

// The programs of a package, with a fault for more than it may have, the one of its root file counted, and for one that
// bears the name of that root program.
const checkPrograms = (params: {
  // null for a library.
  rootProgramName: ProgramName | null;
  rootFilePath: string;
  programs: PackagePrograms;
}): PackagePrograms =>
{
  const programCount = params.programs.found.length + (params.rootProgramName === null ? 0 : 1);

  if (programCount > PACKAGE_PROGRAM_MAX_COUNT)
  {
    return {
      found: [],
      faults: [
        ...params.programs.faults,
        `the package has ${programCount} programs, and at most ${PACKAGE_PROGRAM_MAX_COUNT} are allowed`,
      ],
    };
  }

  const namesake = params.programs.found.find((program) => program.name === params.rootProgramName);

  if (namesake === undefined)
  {
    return params.programs;
  }

  return {
    ...params.programs,
    faults: [
      ...params.programs.faults,
      `${params.rootFilePath} and ${namesake.folderPath} are both the program ${params.rootProgramName}, and each needs a name of its own`,
    ],
  };
};

const joinProgramNames = (rootProgramName: ProgramName | null, programs: PackagePrograms): ProgramName[] =>
{
  const names = programs.found.map((program) => program.name);

  return rootProgramName === null ? names : [rootProgramName, ...names];
};

type NamedPackagePrograms = {
  // Every program, the one of the root file first.
  programNames: ProgramName[];
  // Those below bins/, with every fault a build of the package ends with.
  programs: PackagePrograms;
};

// What the programs of a package are called, as a build of it would find them, without the packages it depends on.
export const namePackagePrograms = (params: {
  manifest: Pick<ProofPackage['manifest'], 'name' | 'root'>;
  // As loadPackagePrograms of package-programs.ts reads them.
  programs: PackagePrograms;
}): NamedPackagePrograms =>
{
  const rootProgramName = getCrateKind(params.manifest.root) === 'program'
    ? getRootProgramName(params.manifest.name)
    : null;
  const programs = checkPrograms({
    rootProgramName: rootProgramName,
    rootFilePath: params.manifest.root,
    programs: params.programs,
  });

  return { programNames: joinProgramNames(rootProgramName, programs), programs: programs };
};

// The faults of a folder of the package, such as bins/, as errors of its crate, which name no place in a file.
export const listEntryErrors = (packageName: PackageName, entries: PackageEntries<unknown>): SourceError[] =>
{
  return entries.faults.map((fault) =>
  {
    return { crateName: packageName, message: fault, place: null };
  });
};

export const getRootCrate = (project: ProofProject): ProofCrate =>
{
  const rootCrate = project.crates.at(-1);

  if (rootCrate === undefined)
  {
    throw new Error('A project holds no crate.');
  }

  return rootCrate;
};

// Each program of the root, the one of its root file first.
export const listProgramNames = (project: ProofProject): ProgramName[] =>
{
  const rootCrate = getRootCrate(project);
  const rootProgramName = rootCrate.kind === 'program' ? getRootProgramName(rootCrate.name) : null;

  return joinProgramNames(rootProgramName, project.programs);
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
  const rootPackage = params.packages.find((proofPackage) => proofPackage.manifest.name === params.rootName);
  const rootCrate = cratesByName.get(params.rootName);

  if (rootPackage === undefined || rootCrate === undefined)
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

  const { programs } = namePackagePrograms({ manifest: rootPackage.manifest, programs: params.programs });

  return { kind: 'built', project: { crates: [...orderedCrates.values()], programs: programs } };
};
