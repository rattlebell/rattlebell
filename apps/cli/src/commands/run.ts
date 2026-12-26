import type { Command } from '../command.ts';
import type { CompilerCommandText } from '../toolchain/host.ts';

import { processEndToExitStatus } from '@rattlebell/child-process/foreground-process';
import { listProgramNames } from '@rattlebell/proof-system/proof-project';

import { formatTargetOption, parseTargetOption } from '../resolve/build-target.ts';
import { chooseProgram } from '../resolve/program-choice.ts';
import { runBuiltProgram } from '../toolchain/program-run.ts';
import { buildOpenedProject } from '../toolchain/project-build.ts';
import { openBuildRun } from '../toolchain/project-run.ts';

export type RunResult = {
  outputPath: string;
  // Of the program: its exit code, or 128 plus the number of the signal that ended it.
  exitStatus: number;
};

export const runCommand: Command<'run', RunResult> = {
  run: async (input, context) =>
  {
    const target = parseTargetOption(input.options.target);

    if (!target.success)
    {
      return target;
    }

    const targetOption = formatTargetOption(target.value);
    const commandText: CompilerCommandText = `bell run${targetOption}`;
    const opened = await openBuildRun({ context: context, commandText: commandText, target: target.value });

    if (!opened.success)
    {
      return opened;
    }

    const { project, programRoute, run } = opened.value;

    const programName = chooseProgram({
      packageName: project.manifest.name,
      programNames: listProgramNames(run.project),
      wantedName: input.options.bin,
      targetOption: targetOption,
    });

    // A fault below bins/ can be why the program is missing, and the build names it.
    if (!programName.success && run.project.programs.faults.length === 0)
    {
      return programName;
    }

    const build = await buildOpenedProject({ opened: opened.value, context: context, commandText: commandText });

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
      commandText: commandText,
      route: programRoute,
      project: { folderPath: project.folderPath, name: project.manifest.name },
      target: target.value,
      programPath: program.path,
      programArguments: input.positionals,
    });

    if (!end.success)
    {
      return end;
    }

    return {
      success: true,
      value: { outputPath: program.path, exitStatus: processEndToExitStatus(end.value) },
    };
  },
  // Stdout is the one of the program.
  blocks: () => [],
  exitStatus: (result) => result.exitStatus,
};
