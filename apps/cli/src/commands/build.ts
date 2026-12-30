import type { CompilerTarget } from '@rattlebell/contract/compilers';
import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageName, ProgramName } from '@rattlebell/contract/names';
import type { BuildMode, FunctionCounts, ProofProject } from '@rattlebell/proof-system/proof-system';

import type { Command } from '../command.ts';
import type { BarPart, Block, NextStep, OutputReader } from '../output/blocks.ts';
import type { BuildCommand } from '../resolve/build-command.ts';

import { compilerTargetTexts } from '@rattlebell/contract/compilers';
import { formatPackageDisplayName } from '@rattlebell/contract/names';
import { getRootCrate, listProgramNames } from '@rattlebell/proof-system/proof-project';

import { resolveBuildOptions } from '../lib/build-options.ts';
import { formatCount } from '../lib/format-count.ts';
import { formatDuration } from '../lib/format-duration.ts';
import { formatNumber } from '../lib/format-number.ts';
import { buildAside, buildNext, buildNote, buildStatus } from '../output/blocks.ts';
import { buildProgramCommand, parseBuildCommand, toBuildCall } from '../resolve/build-command.ts';
import { chooseNamed } from '../resolve/name-choice.ts';
import { findDefaultProgramName } from '../resolve/program-choice.ts';
import {
  buildOpenedProject,
  buildProjectSourcesTexts,
  findFolderFaultsError,
  getProgramRelativePath,
} from '../toolchain/project-build.ts';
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
  // Present for a build of a single named program, which may differ from the default of bell run.
  selectedProgram?: ProgramName;
  // Of that program or the default one, null where bell run asks which.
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

type BuildResultChecked = BuildResultBase & {
  checkOnly: true;
  selectedProgram?: ProgramName;
  outputPath: null;
  programs: [];
};

export type BuildResult = BuildResultPrograms | BuildResultLibrary | BuildResultChecked;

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

const toRunStepCommand = (result: BuildResultPrograms): string =>
{
  const call = toBuildCall('run', result);

  if (result.selectedProgram !== undefined)
  {
    return `${call} --bin ${result.selectedProgram}`;
  }

  return result.outputPath === null ? `${call} --bin <program>` : call;
};

const buildRunStep = (result: BuildResultPrograms, reader: OutputReader): NextStep =>
{
  const runText = `run ${getRunProgramText(result)}`;
  const machineText = reader.platform === 'darwin' ? 'macOS' : 'this machine';

  return {
    command: toRunStepCommand(result),
    text: result.isRunnableOnHost ? runText : `${runText} in Docker, ${machineText} cannot run it directly`,
  };
};

const listNextSteps = (result: BuildResult, reader: OutputReader): NextStep[] =>
{
  const check: NextStep = { command: 'check', text: 'prove the contracts' };

  return 'isRunnableOnHost' in result ? [check, buildRunStep(result, reader)] : [check];
};

const chooseBuiltProgram = (
  project: ProofProject,
  command: BuildCommand,
  wantedName: string | null,
): BellResult<ProgramName | null> =>
{
  if (wantedName === null)
  {
    return { success: true, value: null };
  }

  const root = getRootCrate(project);
  const packageText = formatPackageDisplayName(root.name);
  const [first, ...others] = listProgramNames(project);

  if (first === undefined)
  {
    return {
      success: false,
      error: {
        code: 'invalid-request',
        message: `${packageText} is a library without a program to build.`,
        fix: `Run \`bell ${toBuildCall('build', command)}\` to build the library.`,
      },
    };
  }

  return chooseNamed({
    wantedName: wantedName,
    names: [first, ...others],
    messageStart: `${packageText} has no program`,
    formatCall: (name) => buildProgramCommand(command, name).text,
    closestCallClause: '',
    unknownNameCode: 'invalid-request',
  });
};

export const buildCommand: Command<'build', BuildResult> = {
  run: async (input, context) =>
  {
    const parsed = parseBuildCommand('build', resolveBuildOptions(input.options, context.cwd));

    if (!parsed.success)
    {
      return parsed;
    }

    const program = input.options.bin;
    const command = program === null ? parsed.value : buildProgramCommand(parsed.value, program);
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

    const { project } = opened.value.run;
    const selected = chooseBuiltProgram(project, command, program);

    if (!selected.success)
    {
      // A malformed folder can be the reason the requested program is missing.
      const fault = findFolderFaultsError({
        ...buildProjectSourcesTexts(command.text),
        packageName: opened.value.project.manifest.name,
        folders: [getRootCrate(project).internalCrates, project.programs],
      });

      return { success: false, error: fault ?? selected.error };
    }

    const startedAtMs = context.now().getTime();
    const build = await buildOpenedProject({
      opened: opened.value,
      context: context,
      command: command,
      programNames: selected.value === null ? undefined : [selected.value],
    });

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

    if (command.checkOnly === true)
    {
      return {
        success: true,
        value: {
          ...base,
          checkOnly: true,
          ...(selected.value === null ? {} : { selectedProgram: selected.value }),
          outputPath: null,
          programs: [],
        },
      };
    }

    const programs = build.value.programs;

    if (programs.length === 0)
    {
      return { success: true, value: { ...base, outputPath: null, programs: [] } };
    }

    const defaultName = selected.value ?? findDefaultProgramName({
      packageName: base.name,
      programNames: programs.map((program) => program.name),
    });

    return {
      success: true,
      value: {
        ...base,
        ...(selected.value === null ? {} : { selectedProgram: selected.value }),
        outputPath: programs.find((program) => program.name === defaultName)?.path ?? null,
        programs: programs.map((program) => ({ name: program.name, outputPath: program.path })),
        isRunnableOnHost: opened.value.programRoute.kind === 'native',
        assurance: command.target === 'aarch64-darwin' ? 'tested-not-proved' : null,
      },
    };
  },
  blocks: (result, reader) =>
  {
    if ('checkOnly' in result)
    {
      const chosen = result.selectedProgram === undefined ? '' : ` (program ${result.selectedProgram})`;

      return [
        buildStatus({
          state: 'done',
          title: `Checked the sources of ${formatPackageDisplayName(result.name)}${chosen}`,
          detail: buildAside(formatDuration(result.durationMs)),
          lines: [buildAside('No program built and no proof run')],
        }),
        buildNext({ command: 'check', text: 'prove the contracts' }),
      ];
    }

    return [
      buildBuiltBlock(result, reader),
      ...listProofBlocks(result),
      buildNext(...listNextSteps(result, reader)),
    ];
  },
};
