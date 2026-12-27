import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import { DEFAULT_REGISTRY_URL } from '@rattlebell/contract/commands';
import { collectEachResult } from '@rattlebell/contract/errors';
import { formatPackageDisplayName, formatPackageVersionDisplayName } from '@rattlebell/contract/names';

import type { Command, CommandContext } from '../command.ts';
import type { KeptCommand, KeptPackageRecord } from '../lib/kept-programs.ts';
import type { Block, RichText } from '../output/blocks.ts';
import type { CommandState } from '../resolve/kept-programs.ts';
import type { GlobalCommand } from './keep-programs.ts';

import { loadCommandPlaceState } from '../lib/command-links.ts';
import { buildNote, buildStatus, parseProse } from '../output/blocks.ts';
import { findCommandState } from '../resolve/kept-programs.ts';
import {
  buildFailedPackageBlock,
  formatUpdateCall,
  getCommandPlace,
  listCommandCells,
  nothingKeptBlock,
  toGlobalCommand,
} from './keep-programs.ts';

type ListedCommand = GlobalCommand & {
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

type ListedKeptPackage = ListedKeptPackageKept | ListedKeptPackageBroken;

export type LsGlobalResult = {
  commandFolder: string;
  packages: ListedKeptPackage[];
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

  if (placeState.value.kind !== 'own-link')
  {
    return { success: true, value: findCommandState(placeState.value, null) };
  }

  const programPath = await context.programs.loadProgram(command);

  if (programPath.success)
  {
    return { success: true, value: findCommandState(placeState.value, programPath.value) };
  }

  // Somebody changed the file, so the command no longer runs the program of the record.
  return programPath.error.code === 'integrity-mismatch' ? { success: true, value: 'replaced' } : programPath;
};

const listKeptPackage = async (context: CommandContext, record: KeptPackageRecord): Promise<ListedKeptPackage> =>
{
  if (record.kind === 'broken')
  {
    return record;
  }

  const { keptPackage } = record;
  const commands = await collectEachResult(
    keptPackage.commands,
    async (command): Promise<BellResult<ListedCommand>> =>
    {
      const state = await loadCommandState(context, command);

      return state.success
        ? { success: true, value: { ...toGlobalCommand(command), state: state.value } }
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

const buildStateCell = (state: CommandState): RichText =>
{
  return state === 'linked' ? state : [{ role: 'attention', text: state }];
};

const buildPackageBlock = (listed: ListedKeptPackage): Block =>
{
  if (listed.kind === 'broken')
  {
    return buildFailedPackageBlock(
      `Could not read what is kept of ${formatPackageDisplayName(listed.name)}`,
      listed.error,
    );
  }

  const isWhole = listed.commands.every((command) => command.state === 'linked');
  const updateCall = formatUpdateCall(listed.registryUrl, listed.name);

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
      ...(isWhole ? [] : [buildNote(parseProse(`\`${updateCall}\` brings the commands back in order`))]),
    ],
  });
};

export const lsGlobalCommand: Command<'ls -g', LsGlobalResult> = {
  run: async (_, context) =>
  {
    const records = await context.keptPrograms.loadKeptPackages();

    if (!records.success)
    {
      return records;
    }

    const packages: ListedKeptPackage[] = [];

    for (const record of records.value)
    {
      packages.push(await listKeptPackage(context, record));
    }

    return { success: true, value: { commandFolder: context.commandFolderPath, packages: packages } };
  },
  blocks: (result) => result.packages.length === 0 ? [nothingKeptBlock] : result.packages.map(buildPackageBlock),
};
