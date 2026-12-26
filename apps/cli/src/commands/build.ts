import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { SourceError, SourcesRejected } from '@rattlebell/proof-system/proof-system';

import type { Command } from '../command.ts';
import type { OpenedBuildRun } from '../toolchain/project-run.ts';

import { readFile } from 'node:fs/promises';

import { formatPackageDisplayName } from '@rattlebell/contract/names';

import { attemptFileSystemCall, createProjectFolder, replaceFileWhole } from '../lib/file-system.ts';
import { formatSourcePlace, indentFurtherLines } from '../resolve/answer-text.ts';
import { compilerCommands } from '../toolchain/host.ts';
import { openBuildRun } from '../toolchain/project-run.ts';

type BuildResultProgram = {
  outputPath: string;
  // False when the program was built for x86-64 Linux on a machine that does not run it.
  isRunnableOnHost: boolean;
};

// The root of the project is a library, so the build leaves no program.
type BuildResultLibrary = {
  outputPath: null;
};

export type BuildResult = BuildResultProgram | BuildResultLibrary;

const COMMAND_TEXT = 'bell build';

const PROGRAM_FILE_MODE = 0o755;

const formatSourceError = (error: SourceError): string =>
{
  const placeText = error.place === null ? '' : ` ${formatSourcePlace(error.place)}`;

  return `  ${formatPackageDisplayName(error.crateName)}${placeText}: ${indentFurtherLines(error.message)}`;
};

const buildSourcesRejectedError = (rejected: SourcesRejected): BellError =>
{
  return {
    code: 'build-failed',
    message: `The compiler rejects the sources of the project:
${rejected.errors.map(formatSourceError).join('\n')}`,
    fix:
      `Fix each error at the place it names, or, in an installed package, install another version of it, then run \`${COMMAND_TEXT}\` again.`,
  };
};

// Copies the program out of the work folder, where the next build writes it anew.
const finishBuild = async (params: {
  programFilePath: string | null;
  outputPath: string;
  isProgramRunnable: boolean;
}): Promise<BellResult<BuildResult>> =>
{
  // The callback below needs the path narrowed to a text.
  const programFilePath = params.programFilePath;

  if (programFilePath === null)
  {
    return { success: true, value: { outputPath: null } };
  }

  const program = await attemptFileSystemCall({
    action: 'read the program',
    path: programFilePath,
    call: () => readFile(programFilePath),
  });

  if (!program.success)
  {
    return program;
  }

  const placed = await replaceFileWhole({
    filePath: params.outputPath,
    content: program.value,
    fileMode: PROGRAM_FILE_MODE,
  });

  return placed.success
    ? { success: true, value: { outputPath: params.outputPath, isRunnableOnHost: params.isProgramRunnable } }
    : placed;
};

const buildInWorkFolder = async (params: {
  opened: OpenedBuildRun;
  workFolderPath: string;
  outputPath: string;
}): Promise<BellResult<BuildResult>> =>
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
      return { success: false, error: buildSourcesRejectedError(outcome.value) };
    case 'timed-out':
      throw new Error('A build without a timeout was stopped by one.');
    case 'built':
      return finishBuild({
        programFilePath: outcome.value.programFilePath,
        outputPath: params.outputPath,
        isProgramRunnable: params.opened.isProgramRunnable,
      });
  }
};

export const buildCommand: Command<'build', BuildResult> = {
  run: async (_, context) =>
  {
    const opened = await openBuildRun({ context: context, commandText: COMMAND_TEXT });

    if (!opened.success)
    {
      return opened;
    }

    const { project } = opened.value;
    const outputFolderPath = `${project.folderPath}/${compilerCommands[COMMAND_TEXT].outputFolderPath}`;
    const outputFolder = await createProjectFolder({
      projectFolderPath: project.folderPath,
      folderPath: outputFolderPath,
    });

    if (!outputFolder.success)
    {
      return outputFolder;
    }

    return context.store.runInProjectWorkFolder({
      projectFolderPath: project.folderPath,
      name: 'build',
      run: (workFolderPath) =>
      {
        context.report({
          kind: 'activity',
          label: `Compiling ${formatPackageDisplayName(project.manifest.name)}`,
          progress: null,
        });

        return buildInWorkFolder({
          opened: opened.value,
          workFolderPath: workFolderPath,
          outputPath: `${outputFolderPath}/${project.manifest.name}`,
        });
      },
    });
  },
  text: (result) =>
  {
    if (result.outputPath === null)
    {
      return 'Compiled the project, whose root is a library, so there is no program.';
    }

    return result.isRunnableOnHost
      ? `Built ${result.outputPath}.`
      : `Built ${result.outputPath}, a program for x86-64 Linux, which this machine does not run.`;
  },
};
