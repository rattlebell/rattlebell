import type { SourcePlace } from '@rattlebell/contract/checks';
import type { PackageName } from '@rattlebell/contract/names';
import type { RattleManifest } from '@rattlebell/contract/rattle-manifest';

import type { ProofCrate, ProofProject, SourceError } from '../proof-system.ts';

import { findFreeCrateName, libraryCrateNameSchema, packageNameSchema } from '@rattlebell/contract/names';
import { RATTLE_MANIFEST_FILE_NAME } from '@rattlebell/contract/rattle-manifest';

type ToolProjectFile = {
  // Relative to the folder of the project, with forward slashes.
  relativePath: string;
  text: string;
};

// A project as cargo-rattle reads it: one manifest names every crate, and each crate has a folder of its name.
export type ToolProject = {
  // Each after those it depends on, the root last.
  crates: ProofCrate[];
  rootCrate: ProofCrate;
  // The program a proof puts above a root that is a library; null where the crates stand alone.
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

const buildManifestCrate = (path: string, dependencyNames: PackageName[]): RattleManifest['crates'][PackageName] =>
{
  return { path: path, deps: [standardLibraryName, ...dependencyNames] };
};

const buildManifestFile = (manifest: RattleManifest): ToolProjectFile =>
{
  return { relativePath: RATTLE_MANIFEST_FILE_NAME, text: `${JSON.stringify(manifest, null, 2)}\n` };
};

const getRootCrate = (project: ProofProject): ProofCrate =>
{
  const rootCrate = project.crates.at(-1);

  if (rootCrate === undefined)
  {
    throw new Error('A project holds no crate.');
  }

  return rootCrate;
};

export const buildRattleManifest = (
  project: ProofProject,
  // Relative to the folder of the manifest, with forward slashes; `.` for that folder itself.
  getCratePath: (crate: ProofCrate, rootCrate: ProofCrate) => string,
): RattleManifest =>
{
  const rootCrate = getRootCrate(project);
  const crates: RattleManifest['crates'] = Object.fromEntries(project.crates.map((crate) =>
  {
    return [crate.name, buildManifestCrate(getCratePath(crate, rootCrate), crate.dependencyNames)];
  }));

  return { name: rootCrate.name, version: rootCrate.version, crates: crates };
};

// The manifest of a run, whose folder holds each crate in a folder of its name.
const buildRunManifest = (project: ProofProject): RattleManifest =>
{
  return buildRattleManifest(project, (crate) => crate.name);
};

// The project of every command but a proof: its crates alone.
export const buildToolProject = (project: ProofProject): ToolProject =>
{
  return {
    crates: project.crates,
    rootCrate: getRootCrate(project),
    generatedProgramName: null,
    generatedFiles: [buildManifestFile(buildRunManifest(project))],
    isSourcePath: isCrateSourcePath,
  };
};

// The project of a proof, with a program above a root that is a library, since the tool says less of a library no
// program uses.
export const buildProofToolProject = (project: ProofProject): ToolProject =>
{
  const toolProject: ToolProject = { ...buildToolProject(project), isSourcePath: isProofSourcePath };
  const rootCrate = toolProject.rootCrate;

  if (rootCrate.kind === 'program')
  {
    return toolProject;
  }

  const takenNames = new Set<string>(project.crates.map((crate) => crate.name));
  const programName = packageNameSchema.parse(findFreeCrateName(GENERATED_PROGRAM_NAME_BASE, takenNames));
  const manifest = buildRunManifest(project);

  return {
    ...toolProject,
    generatedProgramName: programName,
    generatedFiles: [
      buildManifestFile({
        ...manifest,
        crates: { ...manifest.crates, [programName]: buildManifestCrate(programName, [rootCrate.name]) },
      }),
      { relativePath: `${programName}/${GENERATED_PROGRAM_ROOT_FILE_PATH}`, text: GENERATED_PROGRAM_SOURCE },
    ],
  };
};

// The program whose verdict covers the project of a proof.
export const getProvedProgramName = (toolProject: ToolProject): PackageName =>
{
  return toolProject.generatedProgramName ?? toolProject.rootCrate.name;
};

const CODE_FOLDER_NAME = 'src';
const logicFolderNames = ['specs', 'lemmas', 'proofs'];

// The folders of a crate the tool reads.
export const sourceFolderNames = [CODE_FOLDER_NAME, ...logicFolderNames];

// The root files the tool knows. It takes no other, and makes a crate of each one it finds.
const toolRootFilePaths = ['src/lib.rt', 'src/lib.rs', 'src/main.rt', 'src/main.rs'];

const bazelFileNames = ['build', 'build.bazel', 'module.bazel', 'repo.bazel', 'workspace', 'workspace.bazel'];

const isBazelFilePath = (relativePath: string): boolean =>
{
  const fileName = relativePath.slice(relativePath.lastIndexOf('/') + 1).toLowerCase();

  return bazelFileNames.includes(fileName) || fileName.endsWith('.bzl');
};

// Says whether a file of the package, by its path relative to it, belongs in the folder of its crate.
export type SourcePathPredicate = (crate: Pick<ProofCrate, 'rootFilePath'>, relativePath: string) => boolean;

const hasDotEntry = (relativePath: string): boolean =>
{
  return relativePath.split('/').some((entryName) => entryName.startsWith('.'));
};

// Beside the code stands any file, since the code can include it, but none a pack leaves out, which are those with a
// name or a folder that starts with a dot. No second root file belongs there, since a package is one crate.
export const isCrateSourcePath: SourcePathPredicate = (crate, relativePath) =>
{
  if (hasDotEntry(relativePath))
  {
    return false;
  }

  if (toolRootFilePaths.includes(relativePath))
  {
    return relativePath === crate.rootFilePath;
  }

  if (relativePath.startsWith(`${CODE_FOLDER_NAME}/`))
  {
    return true;
  }

  return relativePath.endsWith('.antt')
    && logicFolderNames.some((folderName) => relativePath.startsWith(`${folderName}/`));
};

// A proof stops on a file of Bazel, which every other command of the tool takes.
export const isProofSourcePath: SourcePathPredicate = (crate, relativePath) =>
{
  return isCrateSourcePath(crate, relativePath) && !isBazelFilePath(relativePath);
};

const isKnownRootFilePath = (crate: ProofCrate): boolean =>
{
  return toolRootFilePaths.includes(crate.rootFilePath);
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
    const knownPaths = toolRootFilePaths.join(', ');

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

  return params.toolProject.crates.flatMap((crate) =>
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
};

// The crate of the project that answers for a crate the tool names: the root for the generated program. Null for a crate
// that is neither.
export const findAnsweringCrateName = (toolProject: ToolProject, toolCrateName: string): PackageName | null =>
{
  if (toolCrateName === toolProject.generatedProgramName)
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

// The place within the crate; null where the tool names none, or one outside the sources of the crate.
export const findSourcePlace = (crateName: PackageName, toolPlace: ToolPlace): SourcePlace | null =>
{
  const crateFolderPrefix = `${crateName}/`;

  if (toolPlace.file === null || toolPlace.line === null || !toolPlace.file.startsWith(crateFolderPrefix))
  {
    return null;
  }

  return {
    path: toolPlace.file.slice(crateFolderPrefix.length),
    line: toolPlace.line,
    column: toolPlace.column ?? 1,
  };
};
