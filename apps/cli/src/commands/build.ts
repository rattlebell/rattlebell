import type { PackageName } from '@rattlebell/contract/names';
import type { FunctionCounts } from '@rattlebell/proof-system/proof-system';

import type { Command } from '../command.ts';
import type { BarPart, Block, NextStep, OutputReader } from '../output/blocks.ts';

import { formatPackageDisplayName } from '@rattlebell/contract/names';

import { formatCount } from '../lib/format-count.ts';
import { formatDuration } from '../lib/format-duration.ts';
import { formatNumber } from '../lib/format-number.ts';
import { buildAside, buildNext, buildNote, buildStatus } from '../output/blocks.ts';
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

type BuildResultProgram = BuildResultBase & {
  outputPath: string;
  // False when the program was built for x86-64 Linux on a machine that does not run it.
  isRunnableOnHost: boolean;
};

// The root of the project is a library, so the build leaves no program.
type BuildResultLibrary = BuildResultBase & {
  outputPath: null;
};

export type BuildResult = BuildResultProgram | BuildResultLibrary;

const COMMAND_TEXT = 'bell build';

const PROGRAM_PLATFORM_TEXT = 'x86-64 Linux';

const buildOutputLine = (result: BuildResult, reader: OutputReader): string | null =>
{
  if (result.outputPath === null)
  {
    return reader.form === 'plain' ? 'a library, so there is no program' : null;
  }

  const programText = `${getProgramRelativePath(result.name)} · ${PROGRAM_PLATFORM_TEXT}`;

  // A person reads it beside the command that runs the program.
  return reader.form === 'plain' && !result.isRunnableOnHost
    ? `${programText}, which this machine does not run`
    : programText;
};

const buildBuiltBlock = (result: BuildResult, reader: OutputReader): Block =>
{
  const outputLine = buildOutputLine(result, reader);

  return buildStatus({
    state: 'done',
    title: `Built ${formatPackageDisplayName(result.name)}`,
    detail: buildAside(formatDuration(result.durationMs)),
    lines: outputLine === null ? [] : [buildAside(outputLine)],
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

const formatRunText = (isRunnableOnHost: boolean, platform: string): string =>
{
  if (isRunnableOnHost)
  {
    return 'run it';
  }

  return `run it in Docker, ${platform === 'darwin' ? 'macOS' : 'this machine'} cannot run it directly`;
};

const listNextSteps = (result: BuildResult, reader: OutputReader): NextStep[] =>
{
  const check: NextStep = { command: 'check', text: 'prove the contracts' };

  return result.outputPath === null
    ? [check]
    : [check, { command: 'run', text: formatRunText(result.isRunnableOnHost, reader.platform) }];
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

    if (build.value.programPath === null)
    {
      return { success: true, value: { ...base, outputPath: null } };
    }

    return {
      success: true,
      value: {
        ...base,
        outputPath: build.value.programPath,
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
