import type { SourcePlace } from '@rattlebell/contract/checks';
import type { PackageName, ProgramName } from '@rattlebell/contract/names';
import type { RattleManifest } from '@rattlebell/contract/rattle-manifest';

import type { ProofCrate, ProofProgram, ProofProject, SourceError } from '../proof-system.ts';

import {
  findFreeCrateName,
  getRootProgramName,
  libraryCrateNameSchema,
  packageNameSchema,
} from '@rattlebell/contract/names';
import { RATTLE_MANIFEST_FILE_NAME } from '@rattlebell/contract/rattle-manifest';
import { findSourceLanguage } from '@rattlebell/contract/source-language';

import { crateRootFilePaths, getRootCrate, listProgramErrors } from '../proof-project.ts';
import { CODE_FOLDER_NAME, logicFolderNames } from '../source-folders.ts';

type ToolProjectFile = {
  // Relative to the folder of the project, with forward slashes.
  relativePath: string;
  text: string;
};

// A program of the root beside its crate, which is a crate of its own for the tool.
export type ToolProgram = ProofProgram & {
  // No package of the project has its name.
  crate: ProofCrate;
};

// A project as cargo-rattle reads it: one manifest names every crate, and each crate has a folder of its name.
export type ToolProject = {
  // The packages, each after those it depends on, the root last.
  crates: ProofCrate[];
  rootCrate: ProofCrate;
  programs: ToolProgram[];
  // Of the project as it was handed in, for listProjectErrors.
  programErrors: SourceError[];
  // The program a proof puts above a root that is a library without a program; null for every other project.
  generatedProgramName: PackageName | null;
  generatedFiles: ToolProjectFile[];
  // The files of each package that belong in it.
  isSourcePath: SourcePathPredicate;
};

const GENERATED_PROGRAM_NAME_BASE = 'proof_root';
const GENERATED_PROGRAM_ROOT_FILE_PATH = 'src/main.rt';
// It states no goal of its own.
const GENERATED_PROGRAM_SOURCE = 'fn main() {}\n';

const standardLibraryName = libraryCrateNameSchema.parse('std');

const buildManifestFile = (
  rootCrate: ProofCrate,
  crates: Pick<ProofCrate, 'name' | 'dependencyNames'>[],
): ToolProjectFile =>
{
  const manifestCrates: RattleManifest['crates'] = Object.fromEntries(crates.map((crate) =>
  {
    return [crate.name, { path: crate.name, deps: [standardLibraryName, ...crate.dependencyNames] }];
  }));
  const manifest: RattleManifest = { name: rootCrate.name, version: rootCrate.version, crates: manifestCrates };

  return { relativePath: RATTLE_MANIFEST_FILE_NAME, text: `${JSON.stringify(manifest, null, 2)}\n` };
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

// Every program can use what its package uses, and the package itself unless that is a program, on which no crate can
// depend.
const buildToolPrograms = (project: ProofProject): ToolProgram[] =>
{
  const rootCrate = getRootCrate(project);
  const dependencyNames = rootCrate.kind === 'library'
    ? [...rootCrate.dependencyNames, rootCrate.name]
    : rootCrate.dependencyNames;
  const takenNames = new Set<string>(project.crates.map((crate) => crate.name));

  return project.programs.found.map((program) =>
  {
    const crateName = findProgramCrateName(program.name, takenNames);

    takenNames.add(crateName);

    return {
      ...program,
      crate: {
        name: crateName,
        version: rootCrate.version,
        kind: 'program',
        folderPath: `${rootCrate.folderPath}/${program.folderPath}`,
        rootFilePath: program.rootFilePath,
        dependencyNames: dependencyNames,
        unprovedModules: [],
        axioms: [],
      },
    };
  });
};

// The project of every command but a proof: its packages and the programs of its root alone.
export const buildToolProject = (project: ProofProject): ToolProject =>
{
  const rootCrate = getRootCrate(project);
  const programs = buildToolPrograms(project);

  return {
    crates: project.crates,
    rootCrate: rootCrate,
    programs: programs,
    programErrors: listProgramErrors(rootCrate.name, project.programs),
    generatedProgramName: null,
    generatedFiles: [buildManifestFile(rootCrate, [...project.crates, ...programs.map((program) => program.crate)])],
    isSourcePath: isCrateSourcePath,
  };
};

// The project of a proof, with a program above a root that is a library without one, since the tool says less of a
// library no program uses.
export const buildProofToolProject = (project: ProofProject): ToolProject =>
{
  const toolProject: ToolProject = { ...buildToolProject(project), isSourcePath: isProofSourcePath };
  const rootCrate = toolProject.rootCrate;

  if (rootCrate.kind === 'program' || toolProject.programs.length > 0)
  {
    return toolProject;
  }

  const takenNames = new Set<string>(project.crates.map((crate) => crate.name));
  const programName = packageNameSchema.parse(findFreeCrateName(GENERATED_PROGRAM_NAME_BASE, takenNames));

  return {
    ...toolProject,
    generatedProgramName: programName,
    generatedFiles: [
      buildManifestFile(rootCrate, [...project.crates, { name: programName, dependencyNames: [rootCrate.name] }]),
      { relativePath: `${programName}/${GENERATED_PROGRAM_ROOT_FILE_PATH}`, text: GENERATED_PROGRAM_SOURCE },
    ],
  };
};

type LinkedProgram = {
  crateName: PackageName;
  // null for the generated program, which is none of the package.
  name: ProgramName | null;
};

// Every program the tool links, each with a verdict of its own in a proof.
export const listLinkedPrograms = (toolProject: ToolProject): LinkedProgram[] =>
{
  const { rootCrate, generatedProgramName } = toolProject;
  const rootPrograms = rootCrate.kind === 'program'
    ? [{ crateName: rootCrate.name, name: getRootProgramName(rootCrate.name) }]
    : [];
  const generatedPrograms = generatedProgramName === null ? [] : [{ crateName: generatedProgramName, name: null }];

  return [
    ...rootPrograms,
    ...toolProject.programs.map((program) => ({ crateName: program.crate.name, name: program.name })),
    ...generatedPrograms,
  ];
};

const bazelFileNames = ['build', 'build.bazel', 'module.bazel', 'repo.bazel', 'workspace', 'workspace.bazel'];

const getFileName = (relativePath: string): string =>
{
  return relativePath.slice(relativePath.lastIndexOf('/') + 1);
};

const isBazelFilePath = (relativePath: string): boolean =>
{
  const fileName = getFileName(relativePath).toLowerCase();

  return bazelFileNames.includes(fileName) || fileName.endsWith('.bzl');
};

// Says whether a file of the package, by its path relative to it, belongs in the folder of its crate.
export type SourcePathPredicate = (crate: Pick<ProofCrate, 'rootFilePath'>, relativePath: string) => boolean;

// Beside the code stands any file, since the code can include it, but no second root file, since the tool makes a crate
// of each one it finds. Of the other folders the tool takes each file unasked, so one whose name starts with a dot, such
// as a draft, stays out there, as a pack leaves it out.
export const isCrateSourcePath: SourcePathPredicate = (crate, relativePath) =>
{
  if (crateRootFilePaths.includes(relativePath))
  {
    return relativePath === crate.rootFilePath;
  }

  if (relativePath.startsWith(`${CODE_FOLDER_NAME}/`))
  {
    return true;
  }

  return findSourceLanguage(relativePath) === 'antt'
    && !getFileName(relativePath).startsWith('.')
    && logicFolderNames.some((folderName) => relativePath.startsWith(`${folderName}/`));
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
  const programNames = params.toolProject.crates
    .filter((crate) => crate.kind === 'program')
    .map((crate) => crate.name);
  const crateErrors = params.toolProject.crates.flatMap((crate) =>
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

  return [...crateErrors, ...params.toolProject.programErrors];
};

// The package of the project that answers for a crate the tool names: the root for each of its programs and for the
// generated one. Null for a crate that is none of them.
export const findAnsweringCrateName = (toolProject: ToolProject, toolCrateName: string): PackageName | null =>
{
  if (
    toolCrateName === toolProject.generatedProgramName
    || toolProject.programs.some((program) => program.crate.name === toolCrateName)
  )
  {
    return toolProject.rootCrate.name;
  }

  return toolProject.crates.find((crate) => crate.name === toolCrateName)?.name ?? null;
};

// The crate that answers for a file as the tool prints it, relative to the folder of the project.
export const findAnsweringCrateNameOfFile = (toolProject: ToolProject, filePath: string): PackageName | null =>
{
  const separatorIndex = filePath.indexOf('/');

  return separatorIndex === -1 ? null : findAnsweringCrateName(toolProject, filePath.slice(0, separatorIndex));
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
    : line.replace(provingLinePattern, `${textBeforeVersion}${crate.version}`);
};

export type ToolPlace = {
  // As the tool prints it, relative to the folder of the project; null for no place.
  file: string | null;
  line: number | null;
  column: number | null;
};

// Where a crate the tool names stands in the package that answers for it, such as bins/serve/, and empty for the package
// itself. null for the generated program, which stands in no package, and for a crate the project lacks.
export const findCrateFolderPrefix = (toolProject: ToolProject, toolCrateName: string): string | null =>
{
  const program = toolProject.programs.find((entry) => entry.crate.name === toolCrateName);

  if (program !== undefined)
  {
    return `${program.folderPath}/`;
  }

  return toolProject.crates.some((crate) => crate.name === toolCrateName) ? '' : null;
};

// The path of a file of the tool within the package that answers for it; null for a file of no source of the package.
// The tool resolves `.` and `..` in the path of each source, also in one that `#[path]` names, so a path that still
// holds one is no source.
const findPackagePath = (toolProject: ToolProject, crateName: PackageName, toolFilePath: string): string | null =>
{
  const [toolCrateName = '', ...segments] = toolFilePath.split('/');
  const namesFile = segments.length > 0 && !segments.some((segment) => ['', '.', '..'].includes(segment));

  if (!namesFile || findAnsweringCrateName(toolProject, toolCrateName) !== crateName)
  {
    return null;
  }

  const crateFolderPrefix = findCrateFolderPrefix(toolProject, toolCrateName);

  return crateFolderPrefix === null ? null : `${crateFolderPrefix}${segments.join('/')}`;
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
