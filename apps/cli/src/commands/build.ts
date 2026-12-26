import type { PackageName, ProgramName } from '@rattlebell/contract/names';
import type { FunctionCounts } from '@rattlebell/proof-system/proof-system';

import type { Command } from '../command.ts';
import type { BarPart, Block, NextStep, OutputReader } from '../output/blocks.ts';

import { formatPackageDisplayName } from '@rattlebell/contract/names';

import { formatCount } from '../lib/format-count.ts';
import { formatDuration } from '../lib/format-duration.ts';
import { formatNumber } from '../lib/format-number.ts';
import { buildAside, buildNext, buildNote, buildStatus } from '../output/blocks.ts';
import { findDefaultProgramName } from '../resolve/program-choice.ts';
import { buildOpenedProject, getProgramRelativePath } from '../toolchain/project-build.ts';
import { openBuildRun } from '../toolchain/project-run.ts';

type BuildResultBase = {
  // Of the package at the root of the project.
  name: PackageName;
  // Of the build alone, without what bell downloaded or waited for before it.
  durationMs: number;
  // null where the compiler did not say them in a form bell knows.
  functions: FunctionCounts | null;
};

type BuildResultProgram = {
  name: ProgramName;
  outputPath: string;
};

type BuildResultPrograms = BuildResultBase & {
  // Of the program `bell run` starts without --bin; null where it asks which one.
  outputPath: string | null;
  programs: BuildResultProgram[];
  // False when the programs were built for x86-64 Linux on a machine that does not run them.
  isRunnableOnHost: boolean;
};

// The project is a library without a program, so the build leaves none.
type BuildResultLibrary = BuildResultBase & {
  outputPath: null;
  programs: [];
};

export type BuildResult = BuildResultPrograms | BuildResultLibrary;

const COMMAND_TEXT = 'bell build';

const PROGRAM_PLATFORM_TEXT = 'x86-64 Linux';

const listOutputLines = (result: BuildResult, reader: OutputReader): string[] =>
{
  if (!('isRunnableOnHost' in result))
  {
    return reader.form === 'plain' ? ['a library, so there is no program'] : [];
  }

  // A person reads it beside the command that runs the program.
  const hostText = reader.form === 'plain' && !result.isRunnableOnHost ? ', which this machine does not run' : '';

  return result.programs.map((program) =>
  {
    return `${getProgramRelativePath(program.outputPath)} · ${PROGRAM_PLATFORM_TEXT}${hostText}`;
  });
};

const buildBuiltBlock = (result: BuildResult, reader: OutputReader): Block =>
{
  return buildStatus({
    state: 'done',
    title: `Built ${formatPackageDisplayName(result.name)}`,
    detail: buildAside(formatDuration(result.durationMs)),
    lines: listOutputLines(result, reader).map(buildAside),
  });
};

const listFunctionBlocks = (functions: FunctionCounts | null): Block[] =>
{
  if (functions === null || functions.total === 0)
  {
    return [];
  }

  // It speaks of this build, because no build proves anything, also after a check that passed.
  const headline = functions.proved === 0
    ? 'No proof behind this build'
    : `A proof behind ${formatNumber(functions.proved)} of ${
      formatCount(functions.total, 'function', 'functions')
    } of this build`;
  const parts: BarPart[] = [
    { role: 'done', label: 'proved', count: functions.proved },
    { role: 'attention', label: 'contract, no proof', count: functions.contractWithoutProof },
    { role: 'aside', label: 'no contract', count: functions.withoutContract },
  ];

  if (functions.foreign > 0)
  {
    parts.push({ role: 'aside', label: 'foreign', count: functions.foreign });
  }

  return [buildNote(headline), { kind: 'bar', parts: parts, caption: null }];
};

const getRunProgramText = (result: BuildResultPrograms): string =>
{
  if (result.programs.length === 1)
  {
    return 'it';
  }

  return result.programs.find((program) => program.outputPath === result.outputPath)?.name ?? 'one of them';
};

const buildRunStep = (result: BuildResultPrograms, reader: OutputReader): NextStep =>
{
  const runText = `run ${getRunProgramText(result)}`;
  const machineText = reader.platform === 'darwin' ? 'macOS' : 'this machine';

  return {
    command: result.outputPath === null ? 'run --bin <program>' : 'run',
    text: result.isRunnableOnHost ? runText : `${runText} in Docker, ${machineText} cannot run it directly`,
  };
};

const listNextSteps = (result: BuildResult, reader: OutputReader): NextStep[] =>
{
  const check: NextStep = { command: 'check', text: 'prove the contracts' };

  return 'isRunnableOnHost' in result ? [check, buildRunStep(result, reader)] : [check];
};

export const buildCommand: Command<'build', BuildResult> = {
  run: async (_, context) =>
  {
    const opened = await openBuildRun({ context: context, commandText: COMMAND_TEXT });

    if (!opened.success)
    {
      return opened;
    }

    const startedAtMs = context.now().getTime();
    const build = await buildOpenedProject({ opened: opened.value, context: context, commandText: COMMAND_TEXT });

    if (!build.success)
    {
      return build;
    }

    const base: BuildResultBase = {
      name: opened.value.project.manifest.name,
      durationMs: context.now().getTime() - startedAtMs,
      functions: build.value.functions,
    };

    const programs = build.value.programs;

    if (programs.length === 0)
    {
      return { success: true, value: { ...base, outputPath: null, programs: [] } };
    }

    const defaultName = findDefaultProgramName({
      packageName: base.name,
      programNames: programs.map((program) => program.name),
    });

    return {
      success: true,
      value: {
        ...base,
        outputPath: programs.find((program) => program.name === defaultName)?.path ?? null,
        programs: programs.map((program) => ({ name: program.name, outputPath: program.path })),
        isRunnableOnHost: opened.value.programRoute.kind === 'native',
      },
    };
  },
  blocks: (result, reader) =>
  {
    return [
      buildBuiltBlock(result, reader),
      ...listFunctionBlocks(result.functions),
      buildNext(...listNextSteps(result, reader)),
    ];
  },
};
