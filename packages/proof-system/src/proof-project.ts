import type { DependencyListName, ProjectManifest } from '@rattlebell/contract/manifest';
import type {
  CrateName,
  InternalCrateFolderName,
  InternalCrateName,
  PackageName,
  ProgramName,
} from '@rattlebell/contract/names';

import type { CrateCycle } from './crate/graph.ts';
import type {
  CrateFolder,
  CrateUser,
  PackageEntries,
  PackagePrograms,
  ProofCrate,
  ProofInternalCrate,
  ProofProject,
  SourceError,
} from './proof-system.ts';

import { getFileName } from '@rattlebell/contract/file-name';
import { PACKAGE_PROGRAM_MAX_COUNT } from '@rattlebell/contract/limits';
import { getDirectDependencies } from '@rattlebell/contract/manifest';
import { getRootProgramName, listSortedPackageNames, splitInternalCrateName } from '@rattlebell/contract/names';

import { buildCrateClosures, orderByUses } from './crate/graph.ts';
import { crateRootFileNames } from './source-folders.ts';

// What a proof takes from rattlebell.json, as the package or the project states it there.
export type PackageManifest = Pick<ProjectManifest, 'name' | 'version' | 'root' | 'proof' | DependencyListName>;

type ProofProjectBuilt = {
  kind: 'built';
  project: ProofProject;
};

type ProofProjectPackageMissing = {
  kind: 'package-missing';
  name: PackageName;
  dependentName: PackageName;
};

type ProofProjectPackageUnreached = {
  kind: 'package-unreached';
  name: PackageName;
};

export type ProofProjectFault = ProofProjectPackageMissing | CrateCycle<PackageName> | ProofProjectPackageUnreached;

// A fault is a value, so each caller words its own error.
export type ProofProjectResult = ProofProjectBuilt | ProofProjectFault;

// By the name of the file alone, so a root in another folder, such as app/main.rt, is a program too.
export const getCrateKind = (rootFilePath: string): ProofCrate['kind'] =>
{
  return crateRootFileNames.program.includes(getFileName(rootFilePath)) ? 'program' : 'library';
};

// The crate of a package as its manifest alone says it, without what stands in its folder.
export const readManifestCrate = (
  manifest: PackageManifest,
): Omit<ProofCrate, 'folderPath' | 'usedCrateNames' | 'internalCrates'> =>
{
  return {
    name: manifest.name,
    version: manifest.version,
    kind: getCrateKind(manifest.root),
    rootFilePath: manifest.root,
    dependencyNames: listSortedPackageNames(getDirectDependencies(manifest)),
    unprovedModules: manifest.proof?.unprovedModules ?? [],
    axioms: manifest.proof?.axioms ?? [],
  };
};

// The entries of a folder that holds more than a package may have: their faults with the one on the count, and none of
// them found.
export const refuseSurplusEntries = (params: {
  entries: PackageEntries<unknown>;
  // Such as `33 internal crates`.
  countText: string;
  maxCount: number;
}): PackageEntries<never> =>
{
  return {
    found: [],
    faults: [
      ...params.entries.faults,
      `the package has ${params.countText}, and at most ${params.maxCount} are allowed`,
    ],
  };
};

// The programs of a package, with a fault for more than it may have, the one of its root file counted, and for one that
// bears the name of that root program.
const checkPrograms = <TProgram extends CrateFolder<ProgramName>>(params: {
  // null for a library.
  rootProgramName: ProgramName | null;
  rootFilePath: string;
  programs: PackageEntries<TProgram>;
}): PackageEntries<TProgram> =>
{
  const programCount = params.programs.found.length + (params.rootProgramName === null ? 0 : 1);

  if (programCount > PACKAGE_PROGRAM_MAX_COUNT)
  {
    return refuseSurplusEntries({
      entries: params.programs,
      countText: `${programCount} programs`,
      maxCount: PACKAGE_PROGRAM_MAX_COUNT,
    });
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

const joinProgramNames = (
  rootProgramName: ProgramName | null,
  programs: PackageEntries<CrateFolder<ProgramName>>,
): ProgramName[] =>
{
  const names = programs.found.map((program) => program.name);

  return rootProgramName === null ? names : [rootProgramName, ...names];
};

// What the programs of a package are called, as a build of it would find them, without the packages it depends on.
export const namePackagePrograms = <TProgram extends CrateFolder<ProgramName>>(params: {
  packageName: PackageName;
  rootFilePath: string;
  // As the folders alone say them, not checked yet: a second check would state the namesake twice.
  programs: PackageEntries<TProgram>;
}): {
  // Every program, the one of the root file first.
  programNames: ProgramName[];
  // Those below bins/, with every fault a build of the package ends with.
  programs: PackageEntries<TProgram>;
} =>
{
  const rootProgramName = getCrateKind(params.rootFilePath) === 'program'
    ? getRootProgramName(params.packageName)
    : null;
  const programs = checkPrograms({
    rootProgramName: rootProgramName,
    rootFilePath: params.rootFilePath,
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

// Orders the packages below the root, each after those it depends on. The dependencies are every package below the root;
// of two that bear one name, the last one counts.
export const buildProofProject = (params: {
  root: ProofCrate;
  // Of the root, as loadProofPrograms of proof-crate.ts reads them.
  programs: PackagePrograms;
  dependencies: ProofCrate[];
}): ProofProjectResult =>
{
  const cratesByName = new Map([...params.dependencies, params.root].map((crate) => [crate.name, crate]));
  const orderedCrates = orderByUses({
    startCrates: [params.root],
    listUsedNames: (crate) => crate.dependencyNames,
    findCrate: (name, dependent) =>
    {
      const crate = cratesByName.get(name);

      return crate === undefined
        ? { success: false, error: { kind: 'package-missing' as const, name: name, dependentName: dependent.name } }
        : { success: true, value: crate };
    },
  });

  if (!orderedCrates.success)
  {
    return orderedCrates.error;
  }

  const unreachedCrate = [...cratesByName.values()].find((crate) => !orderedCrates.value.includes(crate));

  if (unreachedCrate !== undefined)
  {
    return { kind: 'package-unreached', name: unreachedCrate.name };
  }

  return { kind: 'built', project: { crates: orderedCrates.value, programs: params.programs } };
};

// The internal crates of a package that its main crate uses, directly or through another.
const listReachedCrateNames = (crate: ProofCrate): Set<InternalCrateName> =>
{
  const closures = buildCrateClosures(crate.internalCrates.found.map((internalCrate) =>
  {
    return { name: internalCrate.name, dependencyNames: internalCrate.usedCrateNames };
  }));

  return new Set(crate.usedCrateNames.flatMap((name) => [...closures.get(name) ?? []]));
};

// The package as one that depends on it gets it: without the internal crates its main crate does not reach.
export const toDependencyCrate = (crate: ProofCrate): ProofCrate =>
{
  const reachedNames = listReachedCrateNames(crate);

  return {
    ...crate,
    internalCrates: {
      ...crate.internalCrates,
      found: crate.internalCrates.found.filter((entry) => reachedNames.has(entry.name)),
    },
  };
};

// What the main crate of a package depends on, and each internal crate below it: all its package depends on, and the
// internal crates it uses.
const listDependencyNamesUpToMain = (packageCrate: ProofCrate, user: CrateUser): CrateName[] =>
{
  return [...packageCrate.dependencyNames, ...user.usedCrateNames];
};

// What a program of the package depends on, and each internal crate its main crate does not reach: the main crate too,
// unless that is a program, on which no crate can depend.
export const listDependencyNamesAboveMain = (packageCrate: ProofCrate, user: CrateUser): CrateName[] =>
{
  const names = listDependencyNamesUpToMain(packageCrate, user);

  return packageCrate.kind === 'program' ? names : [...names, packageCrate.name];
};

// How a path names the folder it starts from.
export const SAME_FOLDER_PATH = '.';

export type PackageCrateRoleMain = {
  kind: 'main';
};

type PackageCrateRoleInternal = {
  kind: 'internal';
  folderName: InternalCrateFolderName;
};

export type PackageCrateRole = PackageCrateRoleMain | PackageCrateRoleInternal;

// A crate of a package as a build of it needs it. The folder of the main crate is SAME_FOLDER_PATH.
export type PackageCrate = CrateFolder<CrateName> & {
  kind: ProofCrate['kind'];
  role: PackageCrateRole;
  // The packages, the internal crates of its own package, and its main crate. Without the library of the compiler.
  dependencyNames: CrateName[];
};

// The main crate of a package and every internal one, each after those it depends on.
export const listPackageCrates = (crate: ProofCrate): PackageCrate[] =>
{
  const reachedNames = listReachedCrateNames(crate);
  const buildInternalPackageCrate = (entry: ProofInternalCrate): PackageCrate =>
  {
    return {
      name: entry.name,
      kind: 'library',
      role: { kind: 'internal', folderName: splitInternalCrateName(entry.name).folderName },
      folderPath: entry.folderPath,
      rootFilePath: entry.rootFilePath,
      dependencyNames: reachedNames.has(entry.name)
        ? listDependencyNamesUpToMain(crate, entry)
        : listDependencyNamesAboveMain(crate, entry),
    };
  };
  const { above = [], below = [] } = Object.groupBy(crate.internalCrates.found, (entry) =>
  {
    return reachedNames.has(entry.name) ? 'below' : 'above';
  });

  return [
    ...below.map(buildInternalPackageCrate),
    {
      name: crate.name,
      kind: crate.kind,
      role: { kind: 'main' },
      folderPath: SAME_FOLDER_PATH,
      rootFilePath: crate.rootFilePath,
      dependencyNames: listDependencyNamesUpToMain(crate, crate),
    },
    ...above.map(buildInternalPackageCrate),
  ];
};

// The internal crate whose folder holds the file; null for a file of the main crate or of a program.
export const findInternalCrateOfPath = (
  crate: Pick<ProofCrate, 'internalCrates'>,
  // Relative to the package.
  path: string,
): ProofInternalCrate | null =>
{
  return crate.internalCrates.found.find((internalCrate) => path.startsWith(`${internalCrate.folderPath}/`)) ?? null;
};
