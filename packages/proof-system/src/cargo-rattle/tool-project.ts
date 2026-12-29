import type { SourcePlace } from '@rattlebell/contract/checks';
import type { CrateName, PackageName, ProgramName } from '@rattlebell/contract/names';
import type { RattleManifest } from '@rattlebell/contract/rattle-manifest';

import type { PackageCrate, PackageCrateRole, PackageCrateRoleMain } from '../proof-project.ts';
import type { PackageTestFiles, ProofCrate, ProofProject, SourceError } from '../proof-system.ts';
import type { SourcePathPredicate } from '../source-folders.ts';

import { getFileName } from '@rattlebell/contract/file-name';
import {
  findFreeCrateName,
  getRootProgramName,
  libraryCrateNameSchema,
  packageNameSchema,
} from '@rattlebell/contract/names';
import { RATTLE_MANIFEST_FILE_NAME } from '@rattlebell/contract/rattle-manifest';

import { buildCrateClosures } from '../crate/graph.ts';
import { TESTS_FOLDER_NAME } from '../package/tests.ts';
import {
  getRootCrate,
  listDependencyNamesAboveMain,
  listEntryErrors,
  listPackageCrates,
  SAME_FOLDER_PATH,
} from '../proof-project.ts';
import { crateRootFilePaths, isCrateSourcePath } from '../source-folders.ts';

type ToolProjectFile = {
  // Relative to the folder of the project, with forward slashes.
  relativePath: string;
  text: string;
};

// No other crate of the project has the name.
type ToolCrateBase = Pick<PackageCrate, 'name' | 'rootFilePath' | 'dependencyNames'> & {
  // The one that answers for the crate.
  package: ProofCrate;
  // Relative to the folder of the project.
  toolFolderPath: string;
};

export type ToolCrateLibrary = ToolCrateBase & {
  kind: 'library';
  role: PackageCrateRole;
  // Relative to the package; SAME_FOLDER_PATH for its main crate.
  sourceFolderPath: string;
};

type ProgramCrateRoleBelowBins = {
  kind: 'below-bins';
};

export type ToolCrateProgram = ToolCrateBase & {
  kind: 'program';
  // An internal crate is a library, so no program is one.
  role: PackageCrateRoleMain | ProgramCrateRoleBelowBins;
  // As the one of a library.
  sourceFolderPath: string;
  // As a person knows it.
  programName: ProgramName;
};

// The program a proof puts above the libraries of the root that no program of it reaches. It stands in no package, and
// its text in the generated files.
type ToolCrateGeneratedProgram = ToolCrateBase & {
  kind: 'generated-program';
};

// A crate that stands in its package.
type ToolSourceCrate = ToolCrateLibrary | ToolCrateProgram;

export type ToolCrate = ToolSourceCrate | ToolCrateGeneratedProgram;

// A project as cargo-rattle reads it.
export type ToolProject = {
  // Each after those it depends on, the root last.
  packages: ProofCrate[];
  rootPackage: ProofCrate;
  // Every crate the tool is handed, each after those it depends on.
  crates: ToolCrate[];
  // The faults of crates/ of each package and of bins/ of the root, for listProjectErrors.
  packageErrors: SourceError[];
  // Of the root, whose tests/ then belongs to the project; null for the project of every command but test.
  testFiles: PackageTestFiles | null;
  generatedFiles: ToolProjectFile[];
  // The files of each crate that belong in it.
  isSourcePath: SourcePathPredicate;
};

const GENERATED_PROGRAM_NAME_BASE = 'proof_root';
const GENERATED_PROGRAM_ROOT_FILE_PATH = 'src/main.rt';
// It states no goal of its own.
const GENERATED_PROGRAM_SOURCE = 'fn main() {}\n';

const standardLibraryName = libraryCrateNameSchema.parse('std');

// In place of posix.join, since this file is pure and imports nothing of node:.
const joinPaths = (folderPath: string, path: string): string =>
{
  if (folderPath === SAME_FOLDER_PATH)
  {
    return path;
  }

  return path === SAME_FOLDER_PATH ? folderPath : `${folderPath}/${path}`;
};

type ManifestCrate = Pick<ToolCrate, 'name' | 'dependencyNames'> & {
  // Relative to the folder of the manifest.
  path: string;
};

const buildManifest = (manifestPackage: ProofCrate, crates: ManifestCrate[]): RattleManifest =>
{
  const manifestCrates: RattleManifest['crates'] = Object.fromEntries(crates.map((crate) =>
  {
    return [crate.name, { path: crate.path, deps: [standardLibraryName, ...crate.dependencyNames] }];
  }));

  return { name: manifestPackage.name, version: manifestPackage.version, crates: manifestCrates };
};

const buildManifestFile = (folderPath: string, manifest: RattleManifest): ToolProjectFile =>
{
  return {
    relativePath: joinPaths(folderPath, RATTLE_MANIFEST_FILE_NAME),
    text: `${JSON.stringify(manifest, null, 2)}\n`,
  };
};

// The one manifest of a project that names every crate itself.
const buildWholeManifestFile = (rootPackage: ProofCrate, crates: ToolCrate[]): ToolProjectFile =>
{
  const manifestCrates = crates.map((crate) => ({ ...crate, path: crate.toolFolderPath }));

  return buildManifestFile(SAME_FOLDER_PATH, buildManifest(rootPackage, manifestCrates));
};

// The tool takes no crate of such a name.
const windowsDeviceNameExpression = /^(?:con|prn|aux|nul|com\d|lpt\d)$/u;
const PROGRAM_CRATE_NAME_BASE = 'program';

// The crate of a program below bins/: its own name where a crate can have it and no other one does, else the first free
// one of program, program_1, …, as for 2048, std, and aux.
const findProgramCrateName = (programName: ProgramName, takenNames: ReadonlySet<string>): PackageName =>
{
  const ownName = packageNameSchema.safeParse(programName);

  return ownName.success && !takenNames.has(ownName.data) && !windowsDeviceNameExpression.test(ownName.data)
    ? ownName.data
    : packageNameSchema.parse(findFreeCrateName(PROGRAM_CRATE_NAME_BASE, takenNames));
};

const buildProgramCrates = (project: ProofProject): ToolCrateProgram[] =>
{
  const rootPackage = getRootCrate(project);
  const takenNames = new Set<string>(project.crates.map((crate) => crate.name));

  return project.programs.found.map((program) =>
  {
    const crateName = findProgramCrateName(program.name, takenNames);

    takenNames.add(crateName);

    return {
      kind: 'program',
      role: { kind: 'below-bins' },
      name: crateName,
      package: rootPackage,
      rootFilePath: program.rootFilePath,
      dependencyNames: listDependencyNamesAboveMain(rootPackage, program),
      toolFolderPath: crateName,
      sourceFolderPath: program.folderPath,
      programName: program.name,
    };
  });
};

const toToolSourceCrate = (cratePackage: ProofCrate, packageCrate: PackageCrate): ToolSourceCrate =>
{
  const crate = {
    name: packageCrate.name,
    package: cratePackage,
    rootFilePath: packageCrate.rootFilePath,
    dependencyNames: packageCrate.dependencyNames,
    toolFolderPath: packageCrate.name,
    sourceFolderPath: packageCrate.folderPath,
  };

  return packageCrate.kind === 'library'
    ? { kind: 'library', role: packageCrate.role, ...crate }
    : { kind: 'program', role: { kind: 'main' }, ...crate, programName: getRootProgramName(cratePackage.name) };
};

// The crates of a package as one that depends on it takes them: its main crate and those this one uses.
const listDependencyCrates = (dependency: ProofCrate): PackageCrate[] =>
{
  return listPackageCrates(dependency).filter((crate) => crate.role.kind === 'main' || crate.role.isUsedByMain);
};

// Each crate in a folder of its name, those of the root last.
const buildSourceCrates = (project: ProofProject): ToolSourceCrate[] =>
{
  const rootPackage = getRootCrate(project);
  const packageCrates = project.crates.flatMap((entry) =>
  {
    const crates = entry.name === rootPackage.name ? listPackageCrates(entry) : listDependencyCrates(entry);

    return crates.map((crate) => toToolSourceCrate(entry, crate));
  });

  return [...packageCrates, ...buildProgramCrates(project)];
};

// What the projects of all commands share, before a manifest names the crates.
type ToolProjectBasis = Omit<ToolProject, 'crates' | 'testFiles' | 'generatedFiles'> & {
  crates: ToolSourceCrate[];
};

const buildToolProjectBasis = (project: ProofProject): ToolProjectBasis =>
{
  const rootPackage = getRootCrate(project);

  return {
    packages: project.crates,
    rootPackage: rootPackage,
    crates: buildSourceCrates(project),
    packageErrors: [
      ...project.crates.flatMap((entry) => listEntryErrors(entry.name, entry.internalCrates)),
      ...listEntryErrors(rootPackage.name, project.programs),
    ],
    isSourcePath: isCrateSourcePath,
  };
};

// The project of a command that takes every crate alike: one manifest names them all, each in a folder of its name.
export const buildToolProject = (project: ProofProject): ToolProject =>
{
  const basis = buildToolProjectBasis(project);

  return {
    ...basis,
    testFiles: null,
    generatedFiles: [buildWholeManifestFile(basis.rootPackage, basis.crates)],
  };
};

const getDependencyFolderPath = (dependency: ProofCrate): string =>
{
  return `dependencies/${dependency.name}`;
};

// The project of a run of tests. Every crate of the root stands as in the package, so a place reads as there. Each other
// package has a manifest of its own, since the tool runs the tests of every crate its first manifest names.
export const buildTestToolProject = (project: ProofProject, testFiles: PackageTestFiles): ToolProject =>
{
  const basis = buildToolProjectBasis(project);
  const rootPackage = basis.rootPackage;
  const dependencies = basis.packages.filter((entry) => entry.name !== rootPackage.name);
  const crates = basis.crates.map((crate) =>
  {
    const packageFolderPath = crate.package.name === rootPackage.name
      ? SAME_FOLDER_PATH
      : getDependencyFolderPath(crate.package);

    return { ...crate, toolFolderPath: joinPaths(packageFolderPath, crate.sourceFolderPath) };
  });
  const buildPackageManifest = (manifestPackage: ProofCrate): RattleManifest =>
  {
    const manifestCrates = basis.crates
      .filter((crate) => crate.package.name === manifestPackage.name)
      .map((crate) => ({ ...crate, path: crate.sourceFolderPath }));

    return buildManifest(manifestPackage, manifestCrates);
  };
  const rootManifest = buildPackageManifest(rootPackage);

  if (dependencies.length > 0)
  {
    rootManifest.packages = Object.fromEntries(dependencies.map((dependency) =>
    {
      return [dependency.name, { version: dependency.version, path: getDependencyFolderPath(dependency) }];
    }));
  }

  return {
    ...basis,
    crates: crates,
    testFiles: testFiles,
    generatedFiles: [
      buildManifestFile(SAME_FOLDER_PATH, rootManifest),
      ...dependencies.map((dependency) =>
      {
        return buildManifestFile(getDependencyFolderPath(dependency), buildPackageManifest(dependency));
      }),
    ],
  };
};

// The crates that stand in a package, without the program a proof generates.
export const listSourceCrates = (toolProject: ToolProject): ToolSourceCrate[] =>
{
  return toolProject.crates.filter((crate) => crate.kind !== 'generated-program');
};

export const listRootSourceCrates = (toolProject: ToolProject): ToolSourceCrate[] =>
{
  return listSourceCrates(toolProject).filter((crate) => crate.package.name === toolProject.rootPackage.name);
};

// The programs of the packages, without the one a proof generates.
export const listPackagePrograms = (toolProject: ToolProject): ToolCrateProgram[] =>
{
  return toolProject.crates.filter((crate) => crate.kind === 'program');
};

// The libraries of the root that stand below no program of its package.
export const listUnlinkedLibraryNames = (toolProject: ToolProject): CrateName[] =>
{
  const closures = buildCrateClosures(toolProject.crates);
  const linkedNames = listPackagePrograms(toolProject).flatMap((crate) => [...closures.get(crate.name) ?? []]);

  return listRootSourceCrates(toolProject)
    .filter((crate) => crate.kind === 'library' && !linkedNames.includes(crate.name))
    .map((crate) => crate.name);
};

// The project of a proof, with a program above each library of the root that no other one links, since the tool says
// less of a library no program uses.
export const buildProofToolProject = (project: ProofProject): ToolProject =>
{
  const toolProject: ToolProject = { ...buildToolProject(project), isSourcePath: isProofSourcePath };
  const unlinkedNames = listUnlinkedLibraryNames(toolProject);

  if (unlinkedNames.length === 0)
  {
    return toolProject;
  }

  const takenNames = new Set<string>(toolProject.crates.map((crate) => crate.name));
  const programName = packageNameSchema.parse(findFreeCrateName(GENERATED_PROGRAM_NAME_BASE, takenNames));
  const crates: ToolCrate[] = [...toolProject.crates, {
    kind: 'generated-program',
    name: programName,
    package: toolProject.rootPackage,
    rootFilePath: GENERATED_PROGRAM_ROOT_FILE_PATH,
    dependencyNames: unlinkedNames,
    toolFolderPath: programName,
  }];

  return {
    ...toolProject,
    crates: crates,
    generatedFiles: [
      buildWholeManifestFile(toolProject.rootPackage, crates),
      { relativePath: joinPaths(programName, GENERATED_PROGRAM_ROOT_FILE_PATH), text: GENERATED_PROGRAM_SOURCE },
    ],
  };
};

const bazelFileNames = ['build', 'build.bazel', 'module.bazel', 'repo.bazel', 'workspace', 'workspace.bazel'];

const isBazelFilePath = (relativePath: string): boolean =>
{
  const fileName = getFileName(relativePath).toLowerCase();

  return bazelFileNames.includes(fileName) || fileName.endsWith('.bzl');
};

// A proof stops on a file of Bazel, which every other command of the tool takes.
export const isProofSourcePath: SourcePathPredicate = (crate, relativePath) =>
{
  return isCrateSourcePath(crate, relativePath) && !isBazelFilePath(relativePath);
};

const isKnownRootFilePath = (crate: ProofCrate): boolean =>
{
  return crateRootFilePaths.includes(crate.rootFilePath);
};

// What a package uses that no proof of the tool takes, by the name an answer gives it.
export type UnsupportedSettingName =
  // The two settings of the package that take something on trust.
  | 'unproved'
  | 'axioms'
  // A root file the tool does not know.
  | 'root'
  // A file that include_str! or include_bytes! takes into the code.
  | 'include'
  // Valid code the proofs of the compiler do not support yet.
  | 'language-feature'
  // An allocator of a library, since the tool proves a library fully only below a program, and each program sets an
  // allocator too.
  | 'global-allocator';

// The settings the package declares that the tool stops on; empty where it declares none.
export const listUnsupportedSettings = (crate: ProofCrate): UnsupportedSettingName[] =>
{
  const settings: [UnsupportedSettingName, boolean][] = [
    ['unproved', crate.unprovedModules.length > 0],
    ['axioms', crate.axioms.length > 0],
    ['root', !isKnownRootFilePath(crate)],
  ];

  return settings.filter(([, isDeclared]) => isDeclared).map(([name]) => name);
};

const listRootFileFaults = (crate: ProofCrate, rootlessPackageNames: PackageName[]): string[] =>
{
  if (!isKnownRootFilePath(crate))
  {
    const knownPaths = crateRootFilePaths.join(', ');

    return [`its root file is ${crate.rootFilePath}, and the tools of Rattle take ${knownPaths} alone`];
  }

  return rootlessPackageNames.includes(crate.name)
    ? [`the package holds no regular file at ${crate.rootFilePath}, which it names as its root`]
    : [];
};

// The errors of the sources for which the tool reads no crate at all and names none as data.
export const listProjectErrors = (params: {
  toolProject: ToolProject;
  // As those of WrittenProject.
  rootlessPackageNames: PackageName[];
}): SourceError[] =>
{
  const programNames = params.toolProject.packages
    .filter((entry) => entry.kind === 'program')
    .map((entry) => entry.name);
  const mainCrateErrors = params.toolProject.packages.flatMap((entry) =>
  {
    const dependencyFaults = entry.dependencyNames
      .filter((dependencyName) => programNames.includes(dependencyName))
      .map((dependencyName) =>
      {
        return `it depends on ${dependencyName}, which is a program, and a crate can depend on a library alone`;
      });

    return [...listRootFileFaults(entry, params.rootlessPackageNames), ...dependencyFaults].map((fault) =>
    {
      return { crateName: entry.name, message: fault, place: null };
    });
  });

  const testFileErrors = params.toolProject.testFiles === null
    ? []
    : listEntryErrors(params.toolProject.rootPackage.name, params.toolProject.testFiles);

  return [...mainCrateErrors, ...params.toolProject.packageErrors, ...testFileErrors];
};

// The package of the project that answers for a crate the tool names; null for a crate that is none of the project.
export const findAnsweringPackageName = (toolProject: ToolProject, toolCrateName: string): PackageName | null =>
{
  return toolProject.crates.find((crate) => crate.name === toolCrateName)?.package.name ?? null;
};

type CrateFile = {
  crate: ToolCrate;
  // Relative to the folder of the crate.
  path: string;
};

// Whether the root holds the file where it stands in the folder of the project itself. That folder holds every other
// crate too, and a relative path may lead to the standard library, so the root answers for its own folders alone.
const isProjectFolderSource = (toolProject: ToolProject, toolFilePath: string): boolean =>
{
  return toolProject.isSourcePath(toolProject.rootPackage, toolFilePath)
    || (toolProject.testFiles !== null && toolFilePath.startsWith(`${TESTS_FOLDER_NAME}/`));
};

// By a path as the tool prints it, relative to the folder of the project; null for a file of no crate, such as one with
// an absolute path.
const findCrateFile = (toolProject: ToolProject, toolFilePath: string): CrateFile | null =>
{
  for (const crate of toolProject.crates)
  {
    const folderPath = crate.toolFolderPath;

    if (folderPath === SAME_FOLDER_PATH && isProjectFolderSource(toolProject, toolFilePath))
    {
      return { crate: crate, path: toolFilePath };
    }

    if (toolFilePath.startsWith(`${folderPath}/`))
    {
      return { crate: crate, path: toolFilePath.slice(folderPath.length + 1) };
    }
  }

  return null;
};

// The package that answers for a file as the tool prints it, relative to the folder of the project.
export const findAnsweringPackageNameOfFile = (toolProject: ToolProject, filePath: string): PackageName | null =>
{
  return findCrateFile(toolProject, filePath)?.crate.package.name ?? null;
};

const provingLinePattern = /^( *Proving (\S+) v)\S+/u;

// A line of the tool that says which crate it proves, with the version of that crate. The one manifest of the project
// holds the version of the root alone, so the tool names that one for each crate.
export const correctProvingLine = (toolProject: ToolProject, line: string): string =>
{
  const [, textBeforeVersion, crateName] = provingLinePattern.exec(line) ?? [];
  const crate = toolProject.crates.find((entry) => entry.name === crateName);

  return textBeforeVersion === undefined || crate === undefined
    ? line
    : line.replace(provingLinePattern, `${textBeforeVersion}${crate.package.version}`);
};

export type ToolPlace = {
  // As the tool prints it, relative to the folder of the project; null for no place.
  file: string | null;
  line: number | null;
  column: number | null;
};

// The path of a file of the tool within the package that answers for it; null for a file of no source of the package.
// The tool resolves `.` and `..` in the path of each source, also in one that `#[path]` names, so a path that still
// holds one is no source.
export const findPackagePath = (
  toolProject: ToolProject,
  packageName: PackageName,
  toolFilePath: string,
): string | null =>
{
  if (toolFilePath.split('/').some((segment) => ['', '.', '..'].includes(segment)))
  {
    return null;
  }

  const crateFile = findCrateFile(toolProject, toolFilePath);

  if (
    crateFile === null || crateFile.crate.kind === 'generated-program' || crateFile.crate.package.name !== packageName
  )
  {
    return null;
  }

  return joinPaths(crateFile.crate.sourceFolderPath, crateFile.path);
};

// The place within the package that answers for it; null where the tool names none, or one outside its sources.
export const findSourcePlace = (params: {
  toolProject: ToolProject;
  packageName: PackageName;
  toolPlace: ToolPlace;
}): SourcePlace | null =>
{
  const toolPlace = params.toolPlace;
  const path = toolPlace.file === null ? null : findPackagePath(params.toolProject, params.packageName, toolPlace.file);

  return path === null || toolPlace.line === null
    ? null
    : { path: path, line: toolPlace.line, column: toolPlace.column ?? 1 };
};
