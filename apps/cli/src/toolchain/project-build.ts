import type { CommandError } from '@rattlebell/contract/command-json';
import type { CompilerTarget } from '@rattlebell/contract/compilers';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageName, ProgramName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';
import type {
  BuildMode,
  BuildOutcome,
  BuildRun,
  FunctionCounts,
  PackageEntries,
  ProjectCrates,
  ProjectRunUnanswered,
  ProofCrate,
  RejectedSourceError,
  SourceError,
  UnpackedToolchain,
} from '@rattlebell/proof-system/proof-system';

import type { CommandContext } from '../command.ts';
import type { Project } from '../lib/project.ts';
import type { ProjectWorkFolder } from '../lib/store.ts';
import type { BuildCommand, BuildVariant } from '../resolve/build-command.ts';
import type { CompilerCommandText } from './host.ts';
import type { CompilerRun, OpenedProgramRun } from './project-run.ts';

import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';

import { collectEachResult } from '@rattlebell/contract/errors';
import {
  formatPackageDisplayName,
  formatPackageVersionDisplayName,
  getRootProgramName,
} from '@rattlebell/contract/names';
import { getRootCrate, listEntryErrors } from '@rattlebell/proof-system/proof-project';

import { attemptFileSystemCall, createProjectFolder, replaceFileWhole } from '../lib/file-system.ts';
import { formatSourceMessage, formatSourcePlace } from '../resolve/answer-text.ts';
import { buildNamedRunCommand, toBuildCall } from '../resolve/build-command.ts';
import { explainUnknownInternalCrates } from '../resolve/unknown-internal-crates.ts';

type ProjectProgram = {
  name: ProgramName;
  // Absolute, in the project.
  path: string;
};

export type ProjectBuild = {
  // The one of the root file first. None for a library without a program or a check of the sources.
  programs: ProjectProgram[];
  // null where the compiler did not say them in a form bell knows.
  functions: FunctionCounts | null;
};

// docs/building.md promises the output folder of each mode and target to scripts.
const outputFolderPathsByMode = {
  development: '.rattlebell/build',
  release: '.rattlebell/release',
} as const satisfies Record<BuildMode, string>;

type TargetFolderEndings = {
  // Behind the output folder of the mode.
  outputFolderEnding: string;
  // Behind the start of the work folder, which both modes share: the proof system keeps what each one compiled in a
  // folder of its own there.
  workFolderEnding: string;
};

// Each target has its own, so a build for one leaves the programs of the other. No program is named like a folder that
// stands beside it, for a Mac or for the dependencies, since the name of a program holds no hyphen.
const folderEndingsByTarget = {
  'x86_64-linux': { outputFolderEnding: '', workFolderEnding: '' },
  'aarch64-darwin': { outputFolderEnding: '/aarch64-darwin', workFolderEnding: '-aarch64-darwin' },
} as const satisfies Record<CompilerTarget, TargetFolderEndings>;

const DEPENDENCY_PROGRAMS_FOLDER_NAME = 'dependency-programs';

// Relative to the folder of the project.
const getOutputFolderPath = (variant: BuildVariant): string =>
{
  return `${outputFolderPathsByMode[variant.mode]}${folderEndingsByTarget[variant.target].outputFolderEnding}`;
};

// The path of a program of the project itself, relative to its folder.
export const getProgramRelativePath = (programPath: string, variant: BuildVariant): string =>
{
  return `${getOutputFolderPath(variant)}/${basename(programPath)}`;
};

const PROGRAM_FILE_MODE = 0o755;

const formatSourceError = (error: SourceError): string =>
{
  const placeText = error.place === null ? '' : ` ${formatSourcePlace(error.place)}`;

  return `  ${formatPackageDisplayName(error.crateName)}${placeText}: ${formatSourceMessage(error.message)}`;
};

// What a person can do about rejected sources depends on whose they are, so who builds them words it.
export type SourcesTexts = {
  // What the compiler rejects, such as "the sources of the project".
  sourcesText: string;
  // The fix where it rejects them.
  rejectedFix: string;
};

export const buildProjectSourcesTexts = (commandText: CompilerCommandText): SourcesTexts =>
{
  return {
    sourcesText: 'the sources of the project',
    rejectedFix:
      `Fix each error at the place it names, or, in an installed package, install another version of it, then run \`${commandText}\` again.`,
  };
};

// A version of the registry cannot be mended in place, and a path dependency has no other version to install.
export const buildDependencySourcesTexts = (params: {
  name: PackageName;
  version: Version;
  commandText: CompilerCommandText;
}): SourcesTexts =>
{
  return {
    sourcesText: `the source of ${
      formatPackageVersionDisplayName(params.name, params.version)
    } or of a package below it`,
    rejectedFix:
      `Install another version of the package each error names, or, where that one is a path dependency, fix the error at its place, then run \`${params.commandText}\` again.`,
  };
};

// The root of a run where it is a crate below the project; null where it is the project itself.
const findRootDependency = (rootCrate: ProofCrate, projectName: PackageName): ProofCrate | null =>
{
  // No package below a project can bear its name, because that would be a cycle.
  return rootCrate.name === projectName ? null : rootCrate;
};

export const deriveSourcesTexts = (params: {
  // Of the run, the project or a crate below it.
  rootCrate: ProofCrate;
  projectName: PackageName;
  commandText: CompilerCommandText;
}): SourcesTexts =>
{
  const dependency = findRootDependency(params.rootCrate, params.projectName);

  return dependency === null
    ? buildProjectSourcesTexts(params.commandText)
    : buildDependencySourcesTexts({
      name: dependency.name,
      version: dependency.version,
      commandText: params.commandText,
    });
};

// Where the programs of a build of a project and the work on them go.
type BuildPlaces = {
  // Below the output folder of the variant, each step behind a slash; empty for that folder itself.
  outputSubfolderPath: string;
  workFolder: ProjectWorkFolder;
};

type BuildSubject = SourcesTexts & BuildPlaces;

// The calls that share a work folder differ in their mode and compiler, so name its holder without either.
const toHolderVariant = (command: BuildCommand): BuildVariant =>
{
  return { mode: 'development', target: command.target, compilerFolderPath: null };
};

const buildProjectPlaces = (command: BuildCommand): BuildPlaces =>
{
  return {
    outputSubfolderPath: '',
    workFolder: {
      name: `build${folderEndingsByTarget[command.target].workFolderEnding}`,
      holderText: `bell ${toBuildCall('build', toHolderVariant(command))}`,
    },
  };
};

const buildDependencyPlaces = (dependency: ProofCrate, command: BuildCommand): BuildPlaces =>
{
  const holder = buildNamedRunCommand({
    variant: toHolderVariant(command),
    options: { package: formatPackageDisplayName(dependency.name) },
    words: [],
  });

  return {
    outputSubfolderPath: `/${DEPENDENCY_PROGRAMS_FOLDER_NAME}/${dependency.name}`,
    workFolder: {
      name: `dependency-build${folderEndingsByTarget[command.target].workFolderEnding}/${dependency.name}`,
      holderText: holder.text,
    },
  };
};

const deriveBuildSubject = (opened: OpenedProgramRun, command: BuildCommand): BuildSubject =>
{
  const rootCrate = getRootCrate(opened.run.project);
  const projectName = opened.project.manifest.name;
  const dependency = findRootDependency(rootCrate, projectName);
  const places = dependency === null ? buildProjectPlaces(command) : buildDependencyPlaces(dependency, command);
  const sourcesTexts = deriveSourcesTexts({
    rootCrate: rootCrate,
    projectName: projectName,
    commandText: command.text,
  });

  return { ...sourcesTexts, ...places };
};

const buildSourcesError = (params: { sourcesText: string; errors: SourceError[]; fix: string; }): BellError =>
{
  return {
    code: 'build-failed',
    message: `The compiler rejects ${params.sourcesText}:
${params.errors.map(formatSourceError).join('\n')}`,
    fix: params.fix,
  };
};

type RejectedSources = SourcesTexts & {
  // The checkout, even when the compiler reads a temporary copy or builds a program of a dependency.
  localProject?: Project;
  // With every internal crate of each package, also one the run left out, so the fix tells a missing crate from one out
  // of reach.
  project: ProjectCrates;
};

export const buildRejectedSourcesError = (
  params: RejectedSources & { errors: RejectedSourceError[]; },
): CommandError =>
{
  const error: CommandError = buildSourcesError({
    sourcesText: params.sourcesText,
    errors: params.errors,
    fix: [...explainUnknownInternalCrates(params.errors, params.project), params.rejectedFix].join(' '),
  });

  if (params.localProject !== undefined)
  {
    error.rejectedSources = {
      projectName: params.localProject.manifest.name,
      projectFolder: params.localProject.folderPath,
      errors: params.errors.map(({ crateName, message, place }) => ({ crateName, message, place })),
    };
  }

  return error;
};

type PackageFolders = SourcesTexts & {
  packageName: PackageName;
  // Such as bins/.
  folders: PackageEntries<unknown>[];
};

// The faults of folders of a package, found before any run, in the words of a run that would end at them.
export const buildFolderFaultsError = (params: PackageFolders): BellError =>
{
  return buildSourcesError({
    sourcesText: params.sourcesText,
    errors: params.folders.flatMap((entries) => listEntryErrors(params.packageName, entries)),
    fix: params.rejectedFix,
  });
};

// null where no folder has a fault.
export const findFolderFaultsError = (params: PackageFolders): BellError | null =>
{
  return params.folders.every((entries) => entries.faults.length === 0) ? null : buildFolderFaultsError(params);
};

// The error of a run that sets no timeout and ended without its answer.
export const buildUnansweredRunError = (outcome: ProjectRunUnanswered, sources: RejectedSources): CommandError =>
{
  switch (outcome.kind)
  {
    case 'sources-rejected':
      return buildRejectedSourcesError({ ...sources, errors: outcome.errors });
    case 'timed-out':
      throw new Error('A run without a timeout was stopped by one.');
  }
};

// Builds the programs of the crates of the run, wherever they come from, and leaves them in the work folder.
export const buildPrograms = async (
  params: CompilerRun<UnpackedToolchain> & SourcesTexts & Pick<BuildRun, 'programNames' | 'checkOnly'> & {
    localProject?: Project;
    mode: BuildMode;
    workFolderPath: string;
    // What else helps where the build fails for another reason, as a sentence; null where nothing does.
    failedBuildFix: string | null;
  },
): Promise<BellResult<Extract<BuildOutcome, { kind: 'built'; }>>> =>
{
  const outcome = await params.proofSystem.buildProject({
    ...params.run,
    mode: params.mode,
    ...(params.checkOnly === true ? { checkOnly: true } : {}),
    programNames: params.programNames,
    workFolderPath: params.workFolderPath,
    timeoutSeconds: null,
  });

  if (!outcome.success)
  {
    const { error } = outcome;

    return params.failedBuildFix !== null && error.code === 'build-failed'
      ? { success: false, error: { ...error, fix: `${error.fix} ${params.failedBuildFix}` } }
      : outcome;
  }

  return outcome.value.kind === 'built'
    ? { success: true, value: outcome.value }
    : {
      success: false,
      error: buildUnansweredRunError(outcome.value, {
        ...(params.localProject === undefined ? {} : { localProject: params.localProject }),
        sourcesText: params.sourcesText,
        rejectedFix: params.rejectedFix,
        project: params.run.project,
      }),
    };
};

// The program of the root file keeps the whole name of its package, so no program below bins/ can take its place.
const getProgramFileName = (rootCrate: ProofCrate, programName: ProgramName): string =>
{
  const isRootProgram = rootCrate.kind === 'program' && programName === getRootProgramName(rootCrate.name);

  return isRootProgram ? rootCrate.name : programName;
};

// A machine or a toolchain can refuse the release build of a project that builds for development, such as a machine
// with less address space than the optimizer asks for.
const failedBuildFixesByMode = {
  development: null,
  release: 'Where only the release build fails, leave out `--release` to build for development.',
} as const satisfies Record<BuildMode, string | null>;

// Copies the program out of the work folder, where the next build writes it anew.
const saveProgram = async (builtFilePath: string, programPath: string): Promise<BellResult<null>> =>
{
  const program = await attemptFileSystemCall({
    action: 'read the program',
    path: builtFilePath,
    call: () => readFile(builtFilePath),
  });

  if (!program.success)
  {
    return program;
  }

  return replaceFileWhole({ filePath: programPath, content: program.value, fileMode: PROGRAM_FILE_MODE });
};

const buildInWorkFolder = async (
  params: Pick<BuildRun, 'programNames'> & {
    opened: OpenedProgramRun;
    command: BuildCommand;
    sourcesTexts: SourcesTexts;
    workFolderPath: string;
    outputFolderPath: string;
  },
): Promise<BellResult<ProjectBuild>> =>
{
  const built = await buildPrograms({
    localProject: params.opened.project,
    proofSystem: params.opened.proofSystem,
    run: params.opened.run,
    mode: params.command.mode,
    ...(params.command.checkOnly === true ? { checkOnly: true } : {}),
    programNames: params.programNames,
    workFolderPath: params.workFolderPath,
    sourcesText: params.sourcesTexts.sourcesText,
    rejectedFix: params.sourcesTexts.rejectedFix,
    failedBuildFix: failedBuildFixesByMode[params.command.mode],
  });

  if (!built.success)
  {
    return built;
  }

  if (params.command.checkOnly === true)
  {
    return { success: true, value: { programs: [], functions: built.value.functionCounts } };
  }

  const rootCrate = getRootCrate(params.opened.run.project);
  const programs = await collectEachResult(
    built.value.programs,
    async ({ name, filePath }): Promise<BellResult<ProjectProgram>> =>
    {
      const programPath = `${params.outputFolderPath}/${getProgramFileName(rootCrate, name)}`;
      const saved = await saveProgram(filePath, programPath);

      return saved.success ? { success: true, value: { name: name, path: programPath } } : saved;
    },
  );

  return programs.success
    ? { success: true, value: { programs: programs.value, functions: built.value.functionCounts } }
    : programs;
};

// Builds the root of the run, the project or a dependency of it, in the work folder the store keeps for it, and puts its
// programs into the project.
export const buildOpenedProject = async (
  params: Pick<BuildRun, 'programNames'> & {
    opened: OpenedProgramRun;
    context: CommandContext;
    command: BuildCommand;
  },
): Promise<BellResult<ProjectBuild>> =>
{
  const { project, run } = params.opened;
  const subject = deriveBuildSubject(params.opened, params.command);
  const outputFolderPath = `${project.folderPath}/${getOutputFolderPath(params.command)}${subject.outputSubfolderPath}`;
  if (params.command.checkOnly !== true)
  {
    const outputFolder = await createProjectFolder({
      projectFolderPath: project.folderPath,
      folderPath: outputFolderPath,
    });

    if (!outputFolder.success)
    {
      return outputFolder;
    }
  }

  return params.context.store.runInProjectWorkFolder({
    projectFolderPath: project.folderPath,
    workFolder: subject.workFolder,
    commandText: params.command.text,
    run: (workFolderPath) =>
    {
      params.context.report({
        kind: 'activity',
        label: params.command.checkOnly === true
          ? `Checking the sources of ${formatPackageDisplayName(getRootCrate(run.project).name)}`
          : `Compiling ${formatPackageDisplayName(getRootCrate(run.project).name)} for ${params.command.mode}`,
        progress: null,
      });

      return buildInWorkFolder({
        opened: params.opened,
        command: params.command,
        programNames: params.programNames,
        sourcesTexts: subject,
        workFolderPath: workFolderPath,
        outputFolderPath: outputFolderPath,
      });
    },
  });
};
