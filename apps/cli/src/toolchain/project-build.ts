import type { CompilerTarget } from '@rattlebell/contract/compilers';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageName, ProgramName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';
import type {
  BuildMode,
  BuildOutcome,
  FunctionCounts,
  InstalledToolchain,
  PackageEntries,
  ProjectRunUnanswered,
  ProofCrate,
  ProofProject,
  RejectedSourceError,
  SourceError,
} from '@rattlebell/proof-system/proof-system';

import type { CommandContext } from '../command.ts';
import type { ProjectWorkFolder } from '../lib/store.ts';
import type { BuildCommand, BuildVariant } from '../resolve/build-command.ts';
import type { CompilerCommandText } from './host.ts';
import type { CompilerRun, OpenedBuildRun } from './project-run.ts';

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
  // The one of the root file first; none for a library without a program.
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
type SourcesTexts = {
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
  command: BuildCommand;
}): SourcesTexts =>
{
  return {
    sourcesText: `the source of ${
      formatPackageVersionDisplayName(params.name, params.version)
    } or of a package below it`,
    rejectedFix:
      `Install another version of the package each error names, or, where that one is a path dependency, fix the error at its place, then run \`${params.command.text}\` again.`,
  };
};

// Whose programs a build of a project makes, and where they and the work on them go.
type BuildSubject = SourcesTexts & {
  // Below the output folder of the variant, each step behind a slash; empty for that folder itself.
  outputSubfolderPath: string;
  // Its holder is a call for development, since both modes share the folder.
  workFolder: ProjectWorkFolder;
};

const buildProjectSubject = (command: BuildCommand): BuildSubject =>
{
  return {
    ...buildProjectSourcesTexts(command.text),
    outputSubfolderPath: '',
    workFolder: {
      name: `build${folderEndingsByTarget[command.target].workFolderEnding}`,
      holderText: `bell ${toBuildCall('build', { mode: 'development', target: command.target })}`,
    },
  };
};

const buildDependencySubject = (dependency: ProofCrate, command: BuildCommand): BuildSubject =>
{
  const holder = buildNamedRunCommand({
    variant: { mode: 'development', target: command.target },
    options: { package: formatPackageDisplayName(dependency.name) },
    words: [],
  });

  return {
    ...buildDependencySourcesTexts({ name: dependency.name, version: dependency.version, command: command }),
    outputSubfolderPath: `/${DEPENDENCY_PROGRAMS_FOLDER_NAME}/${dependency.name}`,
    workFolder: {
      name: `dependency-build${folderEndingsByTarget[command.target].workFolderEnding}/${dependency.name}`,
      holderText: holder.text,
    },
  };
};

const deriveBuildSubject = (opened: OpenedBuildRun, command: BuildCommand): BuildSubject =>
{
  const rootCrate = getRootCrate(opened.run.project);

  // No package below a project can bear its name, because that would be a cycle.
  return rootCrate.name === opened.project.manifest.name
    ? buildProjectSubject(command)
    : buildDependencySubject(rootCrate, command);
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
  // What the run compiled.
  project: Pick<ProofProject, 'crates'>;
};

export const buildRejectedSourcesError = (
  params: RejectedSources & { errors: RejectedSourceError[]; },
): BellError =>
{
  return buildSourcesError({
    sourcesText: params.sourcesText,
    errors: params.errors,
    fix: [...explainUnknownInternalCrates(params.errors, params.project), params.rejectedFix].join(' '),
  });
};

// The faults of folders of a package, such as bins/, found before any run, in the words of a run that would end at them.
export const buildFolderFaultsError = (
  params: SourcesTexts & { packageName: PackageName; folders: PackageEntries<unknown>[]; },
): BellError =>
{
  return buildSourcesError({
    sourcesText: params.sourcesText,
    errors: params.folders.flatMap((entries) => listEntryErrors(params.packageName, entries)),
    fix: params.rejectedFix,
  });
};

// The error of a run that sets no timeout and ended without its answer.
export const buildUnansweredRunError = (outcome: ProjectRunUnanswered, sources: RejectedSources): BellError =>
{
  switch (outcome.kind)
  {
    case 'sources-rejected':
      return buildRejectedSourcesError({
        sourcesText: sources.sourcesText,
        rejectedFix: sources.rejectedFix,
        project: sources.project,
        errors: outcome.errors,
      });
    case 'timed-out':
      throw new Error('A run without a timeout was stopped by one.');
  }
};

// Builds the programs of the crates of the run, wherever they come from, and leaves them in the work folder.
export const buildPrograms = async (
  params: CompilerRun<InstalledToolchain> & SourcesTexts & {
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

const buildInWorkFolder = async (params: {
  opened: OpenedBuildRun;
  command: BuildCommand;
  sourcesTexts: SourcesTexts;
  workFolderPath: string;
  outputFolderPath: string;
}): Promise<BellResult<ProjectBuild>> =>
{
  const built = await buildPrograms({
    proofSystem: params.opened.proofSystem,
    run: params.opened.run,
    mode: params.command.mode,
    workFolderPath: params.workFolderPath,
    sourcesText: params.sourcesTexts.sourcesText,
    rejectedFix: params.sourcesTexts.rejectedFix,
    failedBuildFix: failedBuildFixesByMode[params.command.mode],
  });

  if (!built.success)
  {
    return built;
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
export const buildOpenedProject = async (params: {
  opened: OpenedBuildRun;
  context: CommandContext;
  command: BuildCommand;
}): Promise<BellResult<ProjectBuild>> =>
{
  const { project, run } = params.opened;
  const subject = deriveBuildSubject(params.opened, params.command);
  const outputFolderPath = `${project.folderPath}/${getOutputFolderPath(params.command)}${subject.outputSubfolderPath}`;
  const outputFolder = await createProjectFolder({
    projectFolderPath: project.folderPath,
    folderPath: outputFolderPath,
  });

  if (!outputFolder.success)
  {
    return outputFolder;
  }

  return params.context.store.runInProjectWorkFolder({
    projectFolderPath: project.folderPath,
    workFolder: subject.workFolder,
    commandText: params.command.text,
    run: (workFolderPath) =>
    {
      params.context.report({
        kind: 'activity',
        label: `Compiling ${formatPackageDisplayName(getRootCrate(run.project).name)} for ${params.command.mode}`,
        progress: null,
      });

      return buildInWorkFolder({
        opened: params.opened,
        command: params.command,
        sourcesTexts: subject,
        workFolderPath: workFolderPath,
        outputFolderPath: outputFolderPath,
      });
    },
  });
};
