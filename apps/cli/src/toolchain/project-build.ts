import type { CompilerTarget } from '@rattlebell/contract/compilers';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { ProgramName } from '@rattlebell/contract/names';
import type { BuiltProgram, FunctionCounts, SourceError, SourcesRejected } from '@rattlebell/proof-system/proof-system';

import type { CommandContext } from '../command.ts';
import type { ProjectWorkFolderName } from '../lib/store.ts';
import type { CompilerCommandText } from './host.ts';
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

type BuildFolders = {
  // Of the programs, relative to the folder of the project.
  outputFolderPath: string;
  workFolderName: ProjectWorkFolderName;
};

// Each target has its own, so a build for one leaves the programs of the other. No program is named like the folder for
// a Mac, since the name of a program holds no hyphen.
const buildFoldersByTarget = {
  'x86_64-linux': { outputFolderPath: '.rattlebell/build', workFolderName: 'build' },
  'aarch64-darwin': {
    outputFolderPath: '.rattlebell/build/aarch64-darwin',
    workFolderName: 'build-aarch64-darwin',
  },
} as const satisfies Record<CompilerTarget, BuildFolders>;

// The path of a program of a build relative to the folder of the project.
export const getProgramRelativePath = (programPath: string, target: CompilerTarget): string =>
{
  return `${buildFoldersByTarget[target].outputFolderPath}/${basename(programPath)}`;
};

const PROGRAM_FILE_MODE = 0o755;

const formatSourceError = (error: SourceError): string =>
{
  const placeText = error.place === null ? '' : ` ${formatSourcePlace(error.place)}`;

  return `  ${formatPackageDisplayName(error.crateName)}${placeText}: ${indentFurtherLines(error.message)}`;
};

const buildSourcesRejectedError = (rejected: SourcesRejected, commandText: CompilerCommandText): BellError =>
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
  commandText: CompilerCommandText;
  workFolderPath: string;
  outputFolderPath: string;
}): Promise<BellResult<ProjectBuild>> =>
{
  const outcome = await params.opened.proofSystem.buildProject({
    ...params.opened.run,
    workFolderPath: params.workFolderPath,
    timeoutSeconds: null,
  });

  if (!outcome.success)
  {
    return outcome;
  }

  switch (outcome.value.kind)
  {
    case 'sources-rejected':
      return { success: false, error: buildSourcesRejectedError(outcome.value, params.commandText) };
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
  commandText: CompilerCommandText;
}): Promise<BellResult<ProjectBuild>> =>
{
  const { project, run } = params.opened;
  const buildFolders = buildFoldersByTarget[run.toolchain.compiler.target];
  const outputFolderPath = `${project.folderPath}/${buildFolders.outputFolderPath}`;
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
    name: buildFolders.workFolderName,
    run: (workFolderPath) =>
    {
      params.context.report({
        kind: 'activity',
        label: `Compiling ${formatPackageDisplayName(project.manifest.name)}`,
        progress: null,
      });

      return buildInWorkFolder({
        opened: params.opened,
        commandText: params.commandText,
        workFolderPath: workFolderPath,
        outputFolderPath: outputFolderPath,
      });
    },
  });
};
