import type { Command } from '../command.ts';

import { buildOpenedProject } from '../toolchain/project-build.ts';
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

export const buildCommand: Command<'build', BuildResult> = {
  run: async (_, context) =>
  {
    const opened = await openBuildRun({ context: context, commandText: COMMAND_TEXT });

    if (!opened.success)
    {
      return opened;
    }

    const build = await buildOpenedProject({ opened: opened.value, context: context, commandText: COMMAND_TEXT });

    if (!build.success)
    {
      return build;
    }

    if (build.value.programPath === null)
    {
      return { success: true, value: { outputPath: null } };
    }

    return {
      success: true,
      value: {
        outputPath: build.value.programPath,
        isRunnableOnHost: opened.value.programRoute.kind === 'native',
      },
    };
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
