import type { SourcePlace } from '@rattlebell/contract/checks';
import type { CrateName, PackageName, ProgramName } from '@rattlebell/contract/names';
import type { RattleManifest } from '@rattlebell/contract/rattle-manifest';

import type { PackageCrate } from '../proof-project.ts';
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

import { buildCrateClosures } from '../crate-graph.ts';
import { TESTS_FOLDER_NAME } from '../package-tests.ts';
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

type ToolCrateBase = {
  // No other crate of the project has it.
  name: CrateName;
  // The one that answers for the crate.
  package: ProofCrate;
  // Relative to the folder of the crate.
  rootFilePath: string;
  // Without the library of the compiler.
  dependencyNames: CrateName[];
  // Relative to the folder of the project.
  toolFolderPath: string;
};

type ToolCrateLibrary = ToolCrateBase & {
  kind: 'library';
  // Relative to the package; SAME_FOLDER_PATH for its main crate.
  sourceFolderPath: string;
};

type ToolCrateProgram = ToolCrateBase & {
  kind: 'program';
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

const joinPaths = (folderPath: string, path: string): string =>
{
  if (folderPath === SAME_FOLDER_PATH)
  {
    return path;
  }

  return path === SAME_FOLDER_PATH ? folderPath : `${folderPath}/${path}`;
};

// The path from a folder to one that is the same or stands below it.
const getPathFrom = (folderPath: string, pathBelow: string): string =>
{
  if (folderPath === SAME_FOLDER_PATH)
  {
    return pathBelow;
  }

  return pathBelow === folderPath ? SAME_FOLDER_PATH : pathBelow.slice(folderPath.length + 1);
};

const buildManifest = (params: {
  // Relative to the folder of the project, as those of the crates.
  folderPath: string;
  manifestPackage: ProofCrate;
  crates: ToolCrate[];
}): RattleManifest =>
{
  const manifestCrates: RattleManifest['crates'] = Object.fromEntries(params.crates.map((crate) =>
  {
    const path = getPathFrom(params.folderPath, crate.toolFolderPath);

    return [crate.name, { path: path, deps: [standardLibraryName, ...crate.dependencyNames] }];
  }));

  return { name: params.manifestPackage.name, version: params.manifestPackage.version, crates: manifestCrates };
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
  return buildManifestFile(
    SAME_FOLDER_PATH,
    buildManifest({ folderPath: SAME_FOLDER_PATH, manifestPackage: rootPackage, crates: crates }),
  );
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
    ? { kind: 'library', ...crate }
    : { kind: 'program', ...crate, programName: getRootProgramName(cratePackage.name) };
};

// The crates of a package as one that depends on it takes them: its main crate and those this one reaches, which
// listPackageCrates puts in front.
const listDependencyCrates = (dependency: ProofCrate): PackageCrate[] =>
{
  const crates = listPackageCrates(dependency);

  return crates.slice(0, crates.findIndex((crate) => crate.name === dependency.name) + 1);
};

// Each crate in a folder of its name, those of the root last.
const listSourceCrates = (project: ProofProject): ToolSourceCrate[] =>
{
  const rootPackage = getRootCrate(project);
  const packageCrates = project.crates.flatMap((entry) =>
  {
    const crates = entry.name === rootPackage.name ? listPackageCrates(entry) : listDependencyCrates(entry);

    return crates.map((crate) => toToolSourceCrate(entry, crate));
  });

  return [...packageCrates, ...buildProgramCrates(project)];
};

// The project of a command that takes every crate alike: one manifest names them all, each in a folder of its name.
export const buildToolProject = (project: ProofProject): ToolProject =>
{
  const rootPackage = getRootCrate(project);
  const crates = listSourceCrates(project);

  return {
    packages: project.crates,
    rootPackage: rootPackage,
    crates: crates,
    packageErrors: [
      ...project.crates.flatMap((entry) => listEntryErrors(entry.name, entry.internalCrates)),
      ...listEntryErrors(rootPackage.name, project.programs),
    ],
    testFiles: null,
    generatedFiles: [buildWholeManifestFile(rootPackage, crates)],
    isSourcePath: isCrateSourcePath,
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
  const toolProject = buildToolProject(project);
  const rootPackage = toolProject.rootPackage;
  const dependencies = project.crates.filter((entry) => entry.name !== rootPackage.name);
  const crates = listSourceCrates(project).map((crate) =>
  {
    const packageFolderPath = crate.package.name === rootPackage.name
      ? SAME_FOLDER_PATH
      : getDependencyFolderPath(crate.package);

    return { ...crate, toolFolderPath: joinPaths(packageFolderPath, crate.sourceFolderPath) };
  });
  const buildPackageManifest = (manifestPackage: ProofCrate, folderPath: string): RattleManifest =>
  {
    return buildManifest({
      folderPath: folderPath,
      manifestPackage: manifestPackage,
      crates: crates.filter((crate) => crate.package.name === manifestPackage.name),
    });
  };
  const rootManifest = buildPackageManifest(rootPackage, SAME_FOLDER_PATH);

  if (dependencies.length > 0)
  {
    rootManifest.packages = Object.fromEntries(dependencies.map((dependency) =>
    {
      return [dependency.name, { version: dependency.version, path: getDependencyFolderPath(dependency) }];
    }));
  }

  return {
    ...toolProject,
    crates: crates,
    testFiles: testFiles,
    generatedFiles: [
      buildManifestFile(SAME_FOLDER_PATH, rootManifest),
      ...dependencies.map((dependency) =>
      {
        const folderPath = getDependencyFolderPath(dependency);

        return buildManifestFile(folderPath, buildPackageManifest(dependency, folderPath));
      }),
    ],
  };
};

type LinkedProgram = {
  crateName: CrateName;
  // null for the generated program, which is none of the package.
  name: ProgramName | null;
};

// Every program the tool links, each with a verdict of its own in a proof.
export const listLinkedPrograms = (toolProject: ToolProject): LinkedProgram[] =>
{
  return toolProject.crates.filter((crate) => crate.kind !== 'library').map((crate) =>
  {
    return { crateName: crate.name, name: crate.kind === 'program' ? crate.programName : null };
  });
};

// The libraries of the root that stand below no program of the project.
export const listUnlinkedLibraryNames = (toolProject: ToolProject): CrateName[] =>
{
  const closures = buildCrateClosures(toolProject.crates);
  const linkedNames = listLinkedPrograms(toolProject).flatMap(({ crateName }) => [...closures.get(crateName) ?? []]);

  return toolProject.crates
    .filter((crate) => crate.package.name === toolProject.rootPackage.name && !linkedNames.includes(crate.name))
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

const listRootFileFaults = (crate: ProofCrate, rootlessCrateNames: PackageName[]): string[] =>
{
  if (!isKnownRootFilePath(crate))
  {
    const knownPaths = crateRootFilePaths.join(', ');

    return [`its root file is ${crate.rootFilePath}, and the tools of Rattle take ${knownPaths} alone`];
  }

  return rootlessCrateNames.includes(crate.name)
    ? [`the package holds no regular file at ${crate.rootFilePath}, which it names as its root`]
    : [];
};

// The errors of the sources for which the tool reads no crate at all and names none as data.
export const listProjectErrors = (params: {
  toolProject: ToolProject;
  // The crates whose package holds no regular file at the path of its root.
  rootlessCrateNames: PackageName[];
}): SourceError[] =>
{
  const { packages, rootPackage, packageErrors, testFiles } = params.toolProject;
  const programNames = packages.filter((crate) => crate.kind === 'program').map((crate) => crate.name);
  const crateErrors = packages.flatMap((crate) =>
  {
    const dependencyFaults = crate.dependencyNames
      .filter((dependencyName) => programNames.includes(dependencyName))
      .map((dependencyName) =>
      {
        return `it depends on ${dependencyName}, which is a program, and a crate can depend on a library alone`;
      });

    return [...listRootFileFaults(crate, params.rootlessCrateNames), ...dependencyFaults].map((fault) =>
    {
      return { crateName: crate.name, message: fault, place: null };
    });
  });

  const testFileErrors = testFiles === null ? [] : listEntryErrors(rootPackage.name, testFiles);

  return [...crateErrors, ...packageErrors, ...testFileErrors];
};

// The package of the project that answers for a crate the tool names; null for a crate that is none of the project.
export const findAnsweringCrateName = (toolProject: ToolProject, toolCrateName: string): PackageName | null =>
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
      return { crate: crate, path: getPathFrom(folderPath, toolFilePath) };
    }
  }

  return null;
};

// The crate that answers for a file as the tool prints it, relative to the folder of the project.
export const findAnsweringCrateNameOfFile = (toolProject: ToolProject, filePath: string): PackageName | null =>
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
  crateName: PackageName,
  toolFilePath: string,
): string | null =>
{
  if (toolFilePath.split('/').some((segment) => ['', '.', '..'].includes(segment)))
  {
    return null;
  }

  const crateFile = findCrateFile(toolProject, toolFilePath);

  if (
    crateFile === null || crateFile.crate.kind === 'generated-program' || crateFile.crate.package.name !== crateName
  )
  {
    return null;
  }

  return joinPaths(crateFile.crate.sourceFolderPath, crateFile.path);
};

// The place within the package that answers for it; null where the tool names none, or one outside its sources.
export const findSourcePlace = (params: {
  toolProject: ToolProject;
  crateName: PackageName;
  toolPlace: ToolPlace;
}): SourcePlace | null =>
{
  const toolPlace = params.toolPlace;
  const path = toolPlace.file === null ? null : findPackagePath(params.toolProject, params.crateName, toolPlace.file);

  return path === null || toolPlace.line === null
    ? null
    : { path: path, line: toolPlace.line, column: toolPlace.column ?? 1 };
};
