import type { CompilerTarget } from '@rattlebell/contract/compilers';
import type { PackageName, ProgramName } from '@rattlebell/contract/names';
import type { BuildMode, FunctionCounts } from '@rattlebell/proof-system/proof-system';

import type { Command } from '../command.ts';
import type { BarPart, Block, NextStep, OutputReader } from '../output/blocks.ts';

import { compilerTargetTexts } from '@rattlebell/contract/compilers';
import { formatPackageDisplayName } from '@rattlebell/contract/names';

import { resolveBuildOptions } from '../lib/build-options.ts';
import { formatCount } from '../lib/format-count.ts';
import { formatDuration } from '../lib/format-duration.ts';
import { formatNumber } from '../lib/format-number.ts';
import { buildAside, buildNext, buildNote, buildStatus } from '../output/blocks.ts';
import { parseBuildCommand, toBuildCall } from '../resolve/build-command.ts';
import { findDefaultProgramName } from '../resolve/program-choice.ts';
import { buildOpenedProject, getProgramRelativePath } from '../toolchain/project-build.ts';
import { openProgramBuild } from '../toolchain/project-run.ts';

type BuildResultBase = {
  // Of the package at the root of the project.
  name: PackageName;
  // release for bell build --release.
  mode: BuildMode;
  target: CompilerTarget;
  // Absolute, the folder of --compiler; null for a build with the toolchain the project pins.
  compilerFolderPath: string | null;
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
  // tested-not-proved for a Mac, since no proof covers such a program. null for x86-64 Linux, where a build says nothing
  // of it and bell check gives the verdict.
  assurance: 'tested-not-proved' | null;
};

// The project is a library without a program, so the build leaves none.
type BuildResultLibrary = BuildResultBase & {
  outputPath: null;
  programs: [];
};

export type BuildResult = BuildResultPrograms | BuildResultLibrary;

const TESTED_NOT_PROVED_HEADLINE = 'Tested, not proved: a proof covers the program for x86-64 Linux alone';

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
    return `${getProgramRelativePath(program.outputPath, result)} · ${compilerTargetTexts[result.target]}${hostText}`;
  });
};

const buildBuiltBlock = (result: BuildResult, reader: OutputReader): Block =>
{
  return buildStatus({
    state: 'done',
    title: `Built ${formatPackageDisplayName(result.name)} for ${result.mode}`,
    detail: buildAside(formatDuration(result.durationMs)),
    lines: listOutputLines(result, reader).map(buildAside),
  });
};

// It speaks of this build, because no build proves anything, also after a check that passed.
const formatProofHeadline = (functions: FunctionCounts): string =>
{
  return functions.proved === 0
    ? 'No proof behind this build'
    : `A proof behind ${formatNumber(functions.proved)} of ${
      formatCount(functions.total, 'function', 'functions')
    } of this build`;
};

const buildFunctionBar = (functions: FunctionCounts): Block =>
{
  const parts: BarPart[] = [
    { role: 'done', label: 'proved', count: functions.proved },
    { role: 'attention', label: 'contract, no proof', count: functions.contractWithoutProof },
    { role: 'aside', label: 'no contract', count: functions.withoutContract },
  ];

  if (functions.foreign > 0)
  {
    parts.push({ role: 'aside', label: 'foreign', count: functions.foreign });
  }

  return { kind: 'bar', parts: parts, caption: null };
};

const listProofBlocks = (result: BuildResult): Block[] =>
{
  const isTestedAlone = 'assurance' in result && result.assurance === 'tested-not-proved';
  const functions = result.functions;

  if (functions === null || functions.total === 0)
  {
    return isTestedAlone ? [buildNote(TESTED_NOT_PROVED_HEADLINE)] : [];
  }

  return [
    buildNote(isTestedAlone ? TESTED_NOT_PROVED_HEADLINE : formatProofHeadline(functions)),
    buildFunctionBar(functions),
  ];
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
  const runCall = toBuildCall('run', result);

  return {
    command: result.outputPath === null ? `${runCall} --bin <program>` : runCall,
    text: result.isRunnableOnHost ? runText : `${runText} in Docker, ${machineText} cannot run it directly`,
  };
};

const listNextSteps = (result: BuildResult, reader: OutputReader): NextStep[] =>
{
  const check: NextStep = { command: 'check', text: 'prove the contracts' };

  return 'isRunnableOnHost' in result ? [check, buildRunStep(result, reader)] : [check];
};

export const buildCommand: Command<'build', BuildResult> = {
  run: async (input, context) =>
  {
    const parsed = parseBuildCommand('build', resolveBuildOptions(input.options, context.cwd));

    if (!parsed.success)
    {
      return parsed;
    }

    const command = parsed.value;
    const opened = await openProgramBuild({
      context: context,
      commandText: command.text,
      target: command.target,
      compilerFolderPath: command.compilerFolderPath,
    });

    if (!opened.success)
    {
      return opened;
    }

    const startedAtMs = context.now().getTime();
    const build = await buildOpenedProject({ opened: opened.value, context: context, command: command });

    if (!build.success)
    {
      return build;
    }

    const base: BuildResultBase = {
      name: opened.value.project.manifest.name,
      mode: command.mode,
      target: command.target,
      compilerFolderPath: command.compilerFolderPath,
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
        assurance: command.target === 'aarch64-darwin' ? 'tested-not-proved' : null,
      },
    };
  },
  blocks: (result, reader) =>
  {
    return [
      buildBuiltBlock(result, reader),
      ...listProofBlocks(result),
      buildNext(...listNextSteps(result, reader)),
    ];
  },
};
