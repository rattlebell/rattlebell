import type { Command } from '../command.ts';

import { processEndToExitStatus } from '@rattlebell/child-process/foreground-process';
import { formatPackageDisplayName } from '@rattlebell/contract/names';

import { runBuiltProgram } from '../toolchain/program-run.ts';
import { buildOpenedProject } from '../toolchain/project-build.ts';
import { openBuildRun } from '../toolchain/project-run.ts';

export type RunResult = {
  outputPath: string;
  // Of the program: its exit code, or 128 plus the number of the signal that ended it.
  exitStatus: number;
};

const COMMAND_TEXT = 'bell run';

export const runCommand: Command<'run', RunResult> = {
  run: async (input, context) =>
  {
    const opened = await openBuildRun({ context: context, commandText: COMMAND_TEXT });

    if (!opened.success)
    {
      return opened;
    }

    const { project, programRoute, run } = opened.value;

    if (run.project.crates.at(-1)?.kind === 'library')
    {
      return {
        success: false,
        error: {
          code: 'invalid-request',
          message: `${formatPackageDisplayName(project.manifest.name)} is a library, so there is no program to run.`,
          fix:
            'Run `bell build` to compile the library, or `bell run` in a project whose root is a program, such as src/main.rt.',
        },
      };
    }

    const build = await buildOpenedProject({ opened: opened.value, context: context, commandText: COMMAND_TEXT });

    if (!build.success)
    {
      return build;
    }

    const { programPath } = build.value;

    if (programPath === null)
    {
      throw new Error('The build of a program left none.');
    }

    const end = await runBuiltProgram({
      context: context,
      commandText: COMMAND_TEXT,
      route: programRoute,
      project: { folderPath: project.folderPath, name: project.manifest.name },
      programPath: programPath,
      programArguments: input.positionals,
    });

    if (!end.success)
    {
      return end;
    }

    return {
      success: true,
      value: { outputPath: programPath, exitStatus: processEndToExitStatus(end.value) },
    };
  },
  // Stdout is the one of the program.
  blocks: () => [],
  exitStatus: (result) => result.exitStatus,
};
