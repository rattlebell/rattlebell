import type { CompilerTarget } from '@rattlebell/contract/compilers';
import type { PackageName, ProgramName } from '@rattlebell/contract/names';
import type { Integrity, Version } from '@rattlebell/contract/versions';

import { processEndToExitStatus } from '@rattlebell/child-process/foreground-process';
import { commandCatalogue } from '@rattlebell/contract/commands';

import type { Command } from '../command.ts';
import type { ReadyProgram } from '../resolve/published-program.ts';

import { formatPackageArgument, parsePackageProgramArgument } from '../lib/package-arguments.ts';
import { listRegistryOptionWords } from '../lib/registry.ts';
import { choosePublishedProgram } from '../resolve/published-program.ts';
import { runBuiltProgram } from '../toolchain/program-run.ts';
import { bringPublishedPrograms, loadPublishedPackage } from './published-program.ts';

const COMMAND_TEXT = 'bell x';

export type XResult = {
  name: PackageName;
  version: Version;
  program: ProgramName;
  target: CompilerTarget;
  origin: ReadyProgram['origin'];
  integrity: Integrity;
  path: string;
  // Of the program: its exit code, or 128 plus the number of the signal that ended it.
  exitStatus: number;
};

export const xCommand: Command<'x', XResult> = {
  run: async (input, context) =>
  {
    const [packageText, ...programArguments] = input.positionals;
    const argument = parsePackageProgramArgument(
      packageText === undefined ? [] : [packageText],
      commandCatalogue.x.usage,
    );

    if (!argument.success)
    {
      return argument;
    }

    const loaded = await loadPublishedPackage({ context: context, ...argument.value });

    if (!loaded.success)
    {
      return loaded;
    }

    const { resolved } = loaded.value;
    // A call bell suggests takes the same package of the same registry as this one.
    const formatCall = (options: string[]): string =>
    {
      return [
        COMMAND_TEXT,
        ...options,
        ...listRegistryOptionWords(context.registryUrl),
        formatPackageArgument(argument.value.name, argument.value.version),
      ].join(' ');
    };
    const programName = choosePublishedProgram({
      resolved: resolved,
      wantedName: input.options.bin,
      formatCall: (name) => formatCall(['--bin', name]),
    });

    if (!programName.success)
    {
      return programName;
    }

    const binWords = input.options.bin === null ? [] : ['--bin', programName.value];
    const programs = await bringPublishedPrograms({
      context: context,
      loaded: loaded.value,
      names: [programName.value],
      wantedTarget: input.options.target,
      isConfirmed: input.options.yes,
      commandText: COMMAND_TEXT,
      confirmedCallText: formatCall(['--yes', ...binWords]),
    });

    if (!programs.success)
    {
      return programs;
    }

    const program = programs.value.find((ready) => ready.name === programName.value);

    if (program === undefined)
    {
      throw new Error(`Nothing brought the program ${programName.value} to this machine.`);
    }

    if (program.origin === 'built')
    {
      context.report({
        kind: 'notice',
        text: `${program.name} is tested, not proved: this machine built it from its source`,
      });
    }

    const end = await runBuiltProgram({
      context: context,
      commandText: COMMAND_TEXT,
      route: { kind: 'native' },
      project: { folderPath: context.cwd, name: resolved.name },
      target: program.target,
      programPath: program.path,
      programArguments: programArguments,
    });

    if (!end.success)
    {
      return end;
    }

    return {
      success: true,
      value: {
        name: resolved.name,
        version: resolved.version.version,
        program: program.name,
        target: program.target,
        origin: program.origin,
        integrity: program.integrity,
        path: program.path,
        exitStatus: processEndToExitStatus(end.value),
      },
    };
  },
  // Stdout is the one of the program.
  blocks: () => [],
  exitStatus: (result) => result.exitStatus,
};
