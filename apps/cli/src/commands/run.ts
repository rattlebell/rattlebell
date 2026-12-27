import type { BuildMode } from '@rattlebell/proof-system/proof-system';

import type { Command } from '../command.ts';

import { processEndToExitStatus } from '@rattlebell/child-process/foreground-process';
import { listProgramNames } from '@rattlebell/proof-system/proof-project';

import { parseBuildCommand } from '../resolve/build-command.ts';
import { chooseProgram } from '../resolve/program-choice.ts';
import { runBuiltProgram } from '../toolchain/program-run.ts';
import { buildOpenedProject } from '../toolchain/project-build.ts';
import { openBuildRun } from '../toolchain/project-run.ts';

export type RunResult = {
  // Of the build before the run: release for bell run --release.
  mode: BuildMode;
  outputPath: string;
  // Of the program: its exit code, or 128 plus the number of the signal that ended it.
  exitStatus: number;
};

export const runCommand: Command<'run', RunResult> = {
  run: async (input, context) =>
  {
    const parsed = parseBuildCommand('run', input.options);

    if (!parsed.success)
    {
      return parsed;
    }

    const command = parsed.value;
    const opened = await openBuildRun({ context: context, commandText: command.text, target: command.target });

    if (!opened.success)
    {
      return opened;
    }

    const { project, programRoute, run } = opened.value;

    const programName = chooseProgram({
      packageName: project.manifest.name,
      programNames: listProgramNames(run.project),
      wantedName: input.options.bin,
      variant: command,
    });

    // A fault below bins/ can be why the program is missing, and the build names it.
    if (!programName.success && run.project.programs.faults.length === 0)
    {
      return programName;
    }

    const build = await buildOpenedProject({ opened: opened.value, context: context, command: command });

    if (!build.success)
    {
      return build;
    }

    if (!programName.success)
    {
      return programName;
    }

    const program = build.value.programs.find((entry) => entry.name === programName.value);

    if (program === undefined)
    {
      throw new Error(`The build left no program ${programName.value}.`);
    }

    const end = await runBuiltProgram({
      context: context,
      commandText: command.text,
      route: programRoute,
      project: { folderPath: project.folderPath, name: project.manifest.name },
      target: command.target,
      programPath: program.path,
      programArguments: input.positionals,
    });

    if (!end.success)
    {
      return end;
    }

    return {
      success: true,
      value: { mode: command.mode, outputPath: program.path, exitStatus: processEndToExitStatus(end.value) },
    };
  },
  // Stdout is the one of the program.
  blocks: () => [],
  exitStatus: (result) => result.exitStatus,
};
