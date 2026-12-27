import type { CompilerTarget } from '@rattlebell/contract/compilers';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { ProgramName } from '@rattlebell/contract/names';
import type {
  BuildMode,
  BuiltProgram,
  FunctionCounts,
  SourceError,
  SourcesRejected,
} from '@rattlebell/proof-system/proof-system';

import type { CommandContext } from '../command.ts';
import type { ProjectWorkFolderName } from '../lib/store.ts';
import type { BuildCommand, BuildVariant } from '../resolve/build-command.ts';
import type { OpenedBuildRun } from './project-run.ts';

import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';

import { formatPackageDisplayName, getRootProgramName } from '@rattlebell/contract/names';

import { attemptFileSystemCall, createProjectFolder, replaceFileWhole } from '../lib/file-system.ts';
import { formatSourcePlace, indentFurtherLines } from '../resolve/answer-text.ts';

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

type TargetFolders = {
  // Below the one of the mode.
  outputSubfolderPath: string;
  // Of both modes: the proof system keeps what each one compiled in a folder of its own there.
  workFolderName: ProjectWorkFolderName;
};

// Each target has its own, so a build for one leaves the programs of the other. No program is named like the folder for
// a Mac, since the name of a program holds no hyphen.
const foldersByTarget = {
  'x86_64-linux': { outputSubfolderPath: '', workFolderName: 'build' },
  'aarch64-darwin': { outputSubfolderPath: '/aarch64-darwin', workFolderName: 'build-aarch64-darwin' },
} as const satisfies Record<CompilerTarget, TargetFolders>;

// Relative to the folder of the project.
const getOutputFolderPath = (variant: BuildVariant): string =>
{
  return `${outputFolderPathsByMode[variant.mode]}${foldersByTarget[variant.target].outputSubfolderPath}`;
};

// The path of a program of a build relative to the folder of the project.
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

const buildSourcesRejectedError = (rejected: SourcesRejected, commandText: BuildCommand['text']): BellError =>
{
  return {
    code: 'build-failed',
    message: `The compiler rejects the sources of the project:
${rejected.errors.map(formatSourceError).join('\n')}`,
    fix:
      `Fix each error at the place it names, or, in an installed package, install another version of it, then run \`${commandText}\` again.`,
  };
};

// The program of the root file keeps the whole name of its package, so no program below bins/ can take its place.
const getProgramFileName = (opened: OpenedBuildRun, programName: ProgramName): string =>
{
  const packageName = opened.project.manifest.name;
  const isRootProgram = opened.run.project.crates.at(-1)?.kind === 'program'
    && programName === getRootProgramName(packageName);

  return isRootProgram ? packageName : programName;
};

// A machine or a toolchain can refuse the release build of a project that builds for development, such as a machine
// with less address space than the optimizer asks for.
const addDevelopmentBuildFix = (error: BellError, mode: BuildMode): BellError =>
{
  return mode === 'release' && error.code === 'build-failed'
    ? {
      ...error,
      fix: `${error.fix} Where only the release build fails, leave out \`--release\` to build for development.`,
    }
    : error;
};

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

const savePrograms = async (params: {
  opened: OpenedBuildRun;
  builtPrograms: BuiltProgram[];
  outputFolderPath: string;
}): Promise<BellResult<ProjectProgram[]>> =>
{
  const programs: ProjectProgram[] = [];

  for (const { name, filePath } of params.builtPrograms)
  {
    const programPath = `${params.outputFolderPath}/${getProgramFileName(params.opened, name)}`;
    const saved = await saveProgram(filePath, programPath);

    if (!saved.success)
    {
      return saved;
    }

    programs.push({ name: name, path: programPath });
  }

  return { success: true, value: programs };
};

const buildInWorkFolder = async (params: {
  opened: OpenedBuildRun;
  command: BuildCommand;
  workFolderPath: string;
  outputFolderPath: string;
}): Promise<BellResult<ProjectBuild>> =>
{
  const outcome = await params.opened.proofSystem.buildProject({
    ...params.opened.run,
    mode: params.command.mode,
    workFolderPath: params.workFolderPath,
    timeoutSeconds: null,
  });

  if (!outcome.success)
  {
    return { success: false, error: addDevelopmentBuildFix(outcome.error, params.command.mode) };
  }

  switch (outcome.value.kind)
  {
    case 'sources-rejected':
      return { success: false, error: buildSourcesRejectedError(outcome.value, params.command.text) };
    case 'timed-out':
      throw new Error('A build without a timeout was stopped by one.');
    case 'built':
    {
      const programs = await savePrograms({
        opened: params.opened,
        builtPrograms: outcome.value.programs,
        outputFolderPath: params.outputFolderPath,
      });

      return programs.success
        ? { success: true, value: { programs: programs.value, functions: outcome.value.functionCounts } }
        : programs;
    }
  }
};

// Builds the project of the run in the work folder the store keeps for it, and puts its programs into the project.
export const buildOpenedProject = async (params: {
  opened: OpenedBuildRun;
  context: CommandContext;
  command: BuildCommand;
}): Promise<BellResult<ProjectBuild>> =>
{
  const { project } = params.opened;
  const outputFolderPath = `${project.folderPath}/${getOutputFolderPath(params.command)}`;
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
    name: foldersByTarget[params.command.target].workFolderName,
    commandText: params.command.text,
    run: (workFolderPath) =>
    {
      params.context.report({
        kind: 'activity',
        label: `Compiling ${formatPackageDisplayName(project.manifest.name)} for ${params.command.mode}`,
        progress: null,
      });

      return buildInWorkFolder({
        opened: params.opened,
        command: params.command,
        workFolderPath: workFolderPath,
        outputFolderPath: outputFolderPath,
      });
    },
  });
};
