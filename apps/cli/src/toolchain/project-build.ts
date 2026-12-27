import type { CompilerTarget } from '@rattlebell/contract/compilers';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageName, ProgramName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';
import type {
  BuildMode,
  BuildOutcome,
  FunctionCounts,
  InstalledToolchain,
  SourceError,
} from '@rattlebell/proof-system/proof-system';

import type { CommandContext } from '../command.ts';
import type { BuildCommand, BuildVariant } from '../resolve/build-command.ts';
import type { CompilerRun, OpenedBuildRun } from './project-run.ts';

import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';

import { collectEachResult } from '@rattlebell/contract/errors';
import {
  formatPackageDisplayName,
  formatPackageVersionDisplayName,
  getRootProgramName,
} from '@rattlebell/contract/names';

import { attemptFileSystemCall, createProjectFolder, replaceFileWhole } from '../lib/file-system.ts';
import { formatSourcePlace, indentFurtherLines } from '../resolve/answer-text.ts';
import { buildNamedRunCommand, toBuildCall } from '../resolve/build-command.ts';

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
  outputFolder: string;
  // Behind the start of the work folder, which both modes share: the proof system keeps what each one compiled in a
  // folder of its own there.
  workFolder: string;
};

// Each target has its own, so a build for one leaves the programs of the other. No program is named like a folder that
// stands beside it, for a Mac or for the dependencies, since the name of a program holds no hyphen.
const foldersByTarget = {
  'x86_64-linux': { outputFolder: '', workFolder: '' },
  'aarch64-darwin': { outputFolder: '/aarch64-darwin', workFolder: '-aarch64-darwin' },
} as const satisfies Record<CompilerTarget, TargetFolderEndings>;

const DEPENDENCY_PROGRAMS_FOLDER_NAME = 'dependency-programs';

// Relative to the folder of the project.
const getOutputFolderPath = (variant: BuildVariant): string =>
{
  return `${outputFolderPathsByMode[variant.mode]}${foldersByTarget[variant.target].outputFolder}`;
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

  return `  ${formatPackageDisplayName(error.crateName)}${placeText}: ${indentFurtherLines(error.message)}`;
};

// What a person can do about rejected sources depends on whose they are, so who builds them words it.
type SourcesTexts = {
  // What the compiler rejects, such as "the sources of the project".
  sourcesText: string;
  // The fix where it rejects them.
  rejectedFix: string;
};

export const buildProjectSourcesTexts = (command: BuildCommand): SourcesTexts =>
{
  return {
    sourcesText: 'the sources of the project',
    rejectedFix:
      `Fix each error at the place it names, or, in an installed package, install another version of it, then run \`${command.text}\` again.`,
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
    sourcesText: `the source of ${formatPackageVersionDisplayName(params.name, params.version)}`,
    rejectedFix: `Install another version of ${
      formatPackageDisplayName(params.name)
    }, or, where it is a path dependency, fix each error at the place it names, then run \`${params.command.text}\` again.`,
  };
};

// Whose programs a build of a project makes, and where they and the work on them go.
export type BuildSubject = SourcesTexts & {
  // The root of the run.
  packageName: PackageName;
  // Below the output folder of the variant, each step behind a slash; empty for that folder itself.
  outputSubfolderPath: string;
  // Below the work folders the store keeps for the project.
  workFolderName: string;
  // What project-busy names as the holder of that folder, the same for both modes, which share it.
  holderText: string;
};

export const buildProjectSubject = (params: {
  name: PackageName;
  command: BuildCommand;
}): BuildSubject =>
{
  const { target } = params.command;

  return {
    ...buildProjectSourcesTexts(params.command),
    packageName: params.name,
    outputSubfolderPath: '',
    workFolderName: `build${foldersByTarget[target].workFolder}`,
    holderText: `bell ${toBuildCall('build', { mode: 'development', target: target })}`,
  };
};

export const buildDependencySubject = (params: {
  name: PackageName;
  // As installed.
  version: Version;
  command: BuildCommand;
}): BuildSubject =>
{
  const { target } = params.command;
  const holder = buildNamedRunCommand(
    { mode: 'development', target: target },
    ['--package', formatPackageDisplayName(params.name)],
  );

  return {
    ...buildDependencySourcesTexts(params),
    packageName: params.name,
    outputSubfolderPath: `/${DEPENDENCY_PROGRAMS_FOLDER_NAME}/${params.name}`,
    workFolderName: `dependency-build${foldersByTarget[target].workFolder}/${params.name}`,
    holderText: holder.text,
  };
};

export const buildRejectedSourcesError = (params: SourcesTexts & { errors: SourceError[]; }): BellError =>
{
  return {
    code: 'build-failed',
    message: `The compiler rejects ${params.sourcesText}:
${params.errors.map(formatSourceError).join('\n')}`,
    fix: params.rejectedFix,
  };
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

  switch (outcome.value.kind)
  {
    case 'sources-rejected':
      return {
        success: false,
        error: buildRejectedSourcesError({
          sourcesText: params.sourcesText,
          rejectedFix: params.rejectedFix,
          errors: outcome.value.errors,
        }),
      };
    case 'timed-out':
      throw new Error('A build without a timeout was stopped by one.');
    case 'built':
      return { success: true, value: outcome.value };
  }
};

// The program of the root file keeps the whole name of its package, so no program below bins/ can take its place.
const getProgramFileName = (params: {
  opened: OpenedBuildRun;
  subject: BuildSubject;
  programName: ProgramName;
}): string =>
{
  const { packageName } = params.subject;
  const isRootProgram = params.opened.run.project.crates.at(-1)?.kind === 'program'
    && params.programName === getRootProgramName(packageName);

  return isRootProgram ? packageName : params.programName;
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
  subject: BuildSubject;
  workFolderPath: string;
  outputFolderPath: string;
}): Promise<BellResult<ProjectBuild>> =>
{
  const built = await buildPrograms({
    proofSystem: params.opened.proofSystem,
    run: params.opened.run,
    mode: params.command.mode,
    workFolderPath: params.workFolderPath,
    sourcesText: params.subject.sourcesText,
    rejectedFix: params.subject.rejectedFix,
    failedBuildFix: failedBuildFixesByMode[params.command.mode],
  });

  if (!built.success)
  {
    return built;
  }

  const programs = await collectEachResult(
    built.value.programs,
    async ({ name, filePath }): Promise<BellResult<ProjectProgram>> =>
    {
      const fileName = getProgramFileName({ opened: params.opened, subject: params.subject, programName: name });
      const programPath = `${params.outputFolderPath}/${fileName}`;
      const saved = await saveProgram(filePath, programPath);

      return saved.success ? { success: true, value: { name: name, path: programPath } } : saved;
    },
  );

  return programs.success
    ? { success: true, value: { programs: programs.value, functions: built.value.functionCounts } }
    : programs;
};

// Builds the subject in the work folder the store keeps for it, and puts its programs into the project.
export const buildOpenedProject = async (params: {
  // Its run has the package of the subject as the root.
  opened: OpenedBuildRun;
  context: CommandContext;
  command: BuildCommand;
  // Built for this command.
  subject: BuildSubject;
}): Promise<BellResult<ProjectBuild>> =>
{
  const { project } = params.opened;
  const outputFolderPath = `${project.folderPath}/${
    getOutputFolderPath(params.command)
  }${params.subject.outputSubfolderPath}`;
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
    folderName: params.subject.workFolderName,
    holderText: params.subject.holderText,
    commandText: params.command.text,
    run: (workFolderPath) =>
    {
      params.context.report({
        kind: 'activity',
        label: `Compiling ${formatPackageDisplayName(params.subject.packageName)} for ${params.command.mode}`,
        progress: null,
      });

      return buildInWorkFolder({
        opened: params.opened,
        command: params.command,
        subject: params.subject,
        workFolderPath: workFolderPath,
        outputFolderPath: outputFolderPath,
      });
    },
  });
};
