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
  // The crate whose verdict covers the project: the root where it is a program, else a program generated above it, since
  // the tool says less of a library no program uses.
  programName: PackageName;
  generatedFiles: ToolProjectFile[];
};

const GENERATED_PROGRAM_NAME_BASE = 'proof_root';
const GENERATED_PROGRAM_ROOT_FILE_PATH = 'src/main.rt';
// It states no goal of its own.
const GENERATED_PROGRAM_SOURCE = 'fn main() {}\n';

const standardLibraryName = libraryCrateNameSchema.parse('std');

const buildManifestCrate = (name: PackageName, dependencyNames: PackageName[]): RattleManifest['crates'][PackageName] =>
{
  return { path: name, deps: [standardLibraryName, ...dependencyNames] };
};

const buildManifestFile = (rootCrate: ProofCrate, crates: RattleManifest['crates']): ToolProjectFile =>
{
  const manifest: RattleManifest = { name: rootCrate.name, version: rootCrate.version, crates: crates };

  return { relativePath: RATTLE_MANIFEST_FILE_NAME, text: `${JSON.stringify(manifest, null, 2)}\n` };
};

export const buildToolProject = (project: ProofProject): ToolProject =>
{
  const rootCrate = project.crates.at(-1);

  if (rootCrate === undefined)
  {
    throw new Error('A project holds no crate.');
  }

  const manifestCrates: RattleManifest['crates'] = Object.fromEntries(project.crates.map((crate) =>
  {
    return [crate.name, buildManifestCrate(crate.name, crate.dependencyNames)];
  }));

  if (rootCrate.kind === 'program')
  {
    return {
      crates: project.crates,
      rootCrate: rootCrate,
      programName: rootCrate.name,
      generatedFiles: [buildManifestFile(rootCrate, manifestCrates)],
    };
  }

  const takenNames = new Set<string>(project.crates.map((crate) => crate.name));
  const programName = packageNameSchema.parse(findFreeCrateName(GENERATED_PROGRAM_NAME_BASE, takenNames));

  return {
    crates: project.crates,
    rootCrate: rootCrate,
    programName: programName,
    generatedFiles: [
      buildManifestFile(rootCrate, {
        ...manifestCrates,
        [programName]: buildManifestCrate(programName, [rootCrate.name]),
      }),
      { relativePath: `${programName}/${GENERATED_PROGRAM_ROOT_FILE_PATH}`, text: GENERATED_PROGRAM_SOURCE },
    ],
  };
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

// Beside the code stands any file, since the code can include it. No second root file belongs there, since a package is
// one crate.
export const isCrateSourcePath: SourcePathPredicate = (crate, relativePath) =>
{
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

// What a package declares that the tool stops on, by the names of its settings, and `root` for a root file it does not
// know.
export const listUnsupportedSettings = (crate: ProofCrate): string[] =>
{
  const settings: [string, boolean][] = [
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
  if (toolCrateName === toolProject.programName)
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
