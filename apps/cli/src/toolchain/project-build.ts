import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { FunctionCounts, SourceError, SourcesRejected } from '@rattlebell/proof-system/proof-system';

import type { CommandContext } from '../command.ts';
import type { CompilerCommandText } from './host.ts';
import type { OpenedBuildRun } from './project-run.ts';

import { readFile } from 'node:fs/promises';

import { formatPackageDisplayName } from '@rattlebell/contract/names';

import { attemptFileSystemCall, createProjectFolder, replaceFileWhole } from '../lib/file-system.ts';
import { formatSourcePlace, indentFurtherLines } from '../resolve/answer-text.ts';

export type ProjectBuild = {
  // Absolute, in the project; null where its root is a library, which leaves no program.
  programPath: string | null;
  // null where the compiler did not say them in a form bell knows.
  functions: FunctionCounts | null;
};

const OUTPUT_FOLDER_PATH = '.rattlebell/build';

// Relative to the folder of the project.
export const getProgramRelativePath = (name: PackageName): string =>
{
  return `${OUTPUT_FOLDER_PATH}/${name}`;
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

  const placed = await replaceFileWhole({
    filePath: programPath,
    content: program.value,
    fileMode: PROGRAM_FILE_MODE,
  });

  return placed.success ? { success: true, value: null } : placed;
};

const buildInWorkFolder = async (params: {
  opened: OpenedBuildRun;
  commandText: CompilerCommandText;
  workFolderPath: string;
  programPath: string;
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
      const { programFilePath, functionCounts } = outcome.value;

      if (programFilePath === null)
      {
        return { success: true, value: { programPath: null, functions: functionCounts } };
      }

      const saved = await saveProgram(programFilePath, params.programPath);

      return saved.success
        ? { success: true, value: { programPath: params.programPath, functions: functionCounts } }
        : saved;
    }
  }
};

// Builds the project of the run in the work folder the store keeps for it, and puts the program into the project.
export const buildOpenedProject = async (params: {
  opened: OpenedBuildRun;
  context: CommandContext;
  commandText: CompilerCommandText;
}): Promise<BellResult<ProjectBuild>> =>
{
  const { project } = params.opened;
  const outputFolderPath = `${project.folderPath}/${OUTPUT_FOLDER_PATH}`;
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
    name: 'build',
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
        programPath: `${project.folderPath}/${getProgramRelativePath(project.manifest.name)}`,
      });
    },
  });
};
