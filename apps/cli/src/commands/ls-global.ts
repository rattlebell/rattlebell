import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import { DEFAULT_REGISTRY_URL } from '@rattlebell/contract/commands';
import { collectEachResult } from '@rattlebell/contract/errors';
import { formatPackageDisplayName, formatPackageVersionDisplayName } from '@rattlebell/contract/names';

import type { Command, CommandContext } from '../command.ts';
import type { KeptCommand, KeptPackageRecord } from '../lib/kept-programs.ts';
import type { ProgramExport } from '../lib/program-transfer.ts';
import type { Block, RichText } from '../output/blocks.ts';
import type { CommandState, StoredProgramState } from '../resolve/kept-programs.ts';

import { loadCommandPlaceState } from '../lib/command-links.ts';
import { exportKeptPackages } from '../lib/program-transfer.ts';
import { buildNote, buildStatus, parseProse } from '../output/blocks.ts';
import { findCommandState, formatKeptUpdateCall } from '../resolve/kept-programs.ts';
import { buildFailedPackageBlock, listCommandCells, nothingKeptBlock } from './kept-command-blocks.ts';
import { getCommandPlace } from './kept-command-links.ts';

type ListedCommand = KeptCommand & {
  state: CommandState;
};

type ListedKeptPackageKept = {
  kind: 'kept';
  name: PackageName;
  version: Version;
  registryUrl: string;
  commands: ListedCommand[];
};

type ListedKeptPackageBroken = {
  kind: 'broken';
  name: PackageName;
  error: BellError;
};

export type ListedKeptPackage = ListedKeptPackageKept | ListedKeptPackageBroken;

export type LsGlobalResult = {
  commandFolder: string;
  packages: ListedKeptPackage[];
};

const loadStoredProgramState = async (
  context: CommandContext,
  command: KeptCommand,
): Promise<BellResult<StoredProgramState>> =>
{
  const programPath = await context.programs.loadProgram(command);

  if (programPath.success)
  {
    return {
      success: true,
      value: programPath.value === null ? { kind: 'missing' } : { kind: 'whole', path: programPath.value },
    };
  }

  return programPath.error.code === 'integrity-mismatch'
    ? { success: true, value: { kind: 'changed' } }
    : programPath;
};

const loadCommandState = async (
  context: CommandContext,
  command: KeptCommand,
): Promise<BellResult<CommandState>> =>
{
  const placeState = await loadCommandPlaceState(getCommandPlace(context, command));

  if (!placeState.success)
  {
    return placeState;
  }

  const programState = await loadStoredProgramState(context, command);

  return programState.success
    ? { success: true, value: findCommandState(placeState.value, programState.value) }
    : programState;
};

const listKeptPackage = async (context: CommandContext, record: KeptPackageRecord): Promise<ListedKeptPackage> =>
{
  if (!record.keptPackage.success)
  {
    return { kind: 'broken', name: record.name, error: record.keptPackage.error };
  }

  const keptPackage = record.keptPackage.value;
  const commands = await collectEachResult(
    keptPackage.commands,
    async (command): Promise<BellResult<ListedCommand>> =>
    {
      const state = await loadCommandState(context, command);

      return state.success
        ? { success: true, value: { ...command, state: state.value } }
        : state;
    },
  );

  return commands.success
    ? {
      kind: 'kept',
      name: keptPackage.name,
      version: keptPackage.version,
      registryUrl: keptPackage.registryUrl,
      commands: commands.value,
    }
    : { kind: 'broken', name: keptPackage.name, error: commands.error };
};

// Each package of the records with the state of its commands. It hashes the file of each command and changes nothing.
export const listKeptPackages = async (
  context: CommandContext,
  records: KeptPackageRecord[],
): Promise<ListedKeptPackage[]> =>
{
  const packages: ListedKeptPackage[] = [];

  for (const record of records)
  {
    packages.push(await listKeptPackage(context, record));
  }

  return packages;
};

export const isKeptPackageWhole = (listed: ListedKeptPackage): boolean =>
{
  return listed.kind === 'kept' && listed.commands.every((command) => command.state === 'linked');
};

const buildStateCell = (state: CommandState): RichText =>
{
  return state === 'linked' ? state : [{ role: 'attention', text: state }];
};

// The way to a package whose commands are all linked. An update replaces nothing of others and no changed file, so
// whatever took the place of a command goes first.
const listRepairLines = (listed: ListedKeptPackageKept): RichText[] =>
{
  const updateText = `\`${formatKeptUpdateCall(listed)}\` brings the commands back in order`;
  const replacedCommands = listed.commands.filter((command) => command.state === 'replaced');

  return replacedCommands.length === 0
    ? [parseProse(updateText)]
    : [
      ...replacedCommands.map((command) =>
      {
        return `Remove what stands at ${command.path}, or, where that is still a link of bell, the changed file it leads to in the program store`;
      }),
      parseProse(`Then ${updateText}`),
    ];
};

export const buildKeptPackageBlock = (listed: ListedKeptPackage): Block =>
{
  if (listed.kind === 'broken')
  {
    return buildFailedPackageBlock(
      `Could not read what is kept of ${formatPackageDisplayName(listed.name)}`,
      listed.error,
    );
  }

  const isWhole = isKeptPackageWhole(listed);

  return buildStatus({
    state: isWhole ? 'done' : 'attention',
    title: formatPackageVersionDisplayName(listed.name, listed.version),
    lines: listed.registryUrl === DEFAULT_REGISTRY_URL ? [] : [`From ${listed.registryUrl}`],
    body: [
      {
        kind: 'table',
        header: null,
        rows: listed.commands.map((command) => [...listCommandCells(command), buildStateCell(command.state)]),
      },
      ...(isWhole ? [] : [buildNote(...listRepairLines(listed))]),
    ],
  });
};

export const lsGlobalCommand: Command<'ls -g', LsGlobalResult | ProgramExport> = {
  run: async (input, context) =>
  {
    const records = await context.keptPrograms.loadKeptPackages(input.options.export ? 'export' : undefined);

    if (!records.success)
    {
      return records;
    }

    if (input.options.export)
    {
      return exportKeptPackages(records.value);
    }

    const packages = await listKeptPackages(context, records.value);

    return { success: true, value: { commandFolder: context.commandFolderPath, packages: packages } };
  },
  blocks: (result) =>
  {
    if ('formatVersion' in result)
    {
      return [{ kind: 'verbatim', text: `${JSON.stringify(result, null, 2)}\n` }];
    }

    return result.packages.length === 0 ? [nothingKeptBlock] : result.packages.map(buildKeptPackageBlock);
  },
};
