import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageName, ProgramName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import { commandCatalogue } from '@rattlebell/contract/commands';
import { formatPackageDisplayName, formatPackageVersionDisplayName } from '@rattlebell/contract/names';

import type { Command } from '../command.ts';
import type { KeptCommand, KeptPackage, KeptPackageChanges, KeptPackageRecord } from '../lib/kept-programs.ts';
import type { Block } from '../output/blocks.ts';
import type { ReleaseAgeFixes } from '../resolve/resolve.ts';
import type { LocalBuild, PlannedCommand } from './keep-programs.ts';
import type { PlannedUpdate, UpdateRun, UpdateSelection } from './kept-package-updates.ts';

import { formatPackageCall } from '../lib/package-arguments.ts';
import { buildAside, buildStatus, parseProse } from '../output/blocks.ts';
import { formatPackageMove } from '../output/package-changes.ts';
import { keepPackagePrograms, parseKeptCompilerPath } from './keep-programs.ts';
import {
  buildCommandTable,
  buildFailedPackageBlock,
  listCommandCells,
  listRemovedLines,
  listUpdateSteps,
  nothingKeptBlock,
} from './kept-command-blocks.ts';
import {
  buildUpdateRun,
  findRecordsToUpdate,
  loadPackageUpdate,
  planKeptPackageUpdates,
  UPDATE_COMMAND_TEXT,
} from './kept-package-updates.ts';
import { getReleaseAgeFixes, reportReleaseAgeFixes } from './published-program.ts';
import { parseReleasedNames } from './update.ts';

type GlobalUpdateUpdated = LocalBuild & ReleaseAgeFixes & {
  outcome: 'updated';
  name: PackageName;
  previousVersion: Version;
  version: Version;
  commands: KeptCommand[];
  removedCommands: ProgramName[];
};

type GlobalUpdateUnchanged = ReleaseAgeFixes & {
  outcome: 'unchanged';
  name: PackageName;
  version: Version;
  commands: KeptCommand[];
};

type GlobalUpdateFailed = {
  outcome: 'failed';
  name: PackageName;
  error: BellError;
};

type GlobalUpdate = GlobalUpdateUpdated | GlobalUpdateUnchanged | GlobalUpdateFailed;

// What the update of a package would do, in the words of the update itself.
type ForeseenGlobalUpdateUpdated = Omit<GlobalUpdateUpdated, 'commands'> & {
  commands: PlannedCommand[];
  // Whether the update asks a person first whether to allow code of the version.
  needsConfirmation: boolean;
};

type ForeseenGlobalUpdateUnchanged = Omit<GlobalUpdateUnchanged, 'commands'> & {
  commands: PlannedCommand[];
};

type ForeseenGlobalUpdate = ForeseenGlobalUpdateUpdated | ForeseenGlobalUpdateUnchanged | GlobalUpdateFailed;

type UpdateGlobalResultDone = {
  isDryRun: false;
  packages: GlobalUpdate[];
};

type UpdateGlobalResultForeseen = {
  isDryRun: true;
  packages: ForeseenGlobalUpdate[];
};

export type UpdateGlobalResult = UpdateGlobalResultDone | UpdateGlobalResultForeseen;

const updateKeptPackage = async (
  run: UpdateRun,
  changes: KeptPackageChanges,
  keptPackage: KeptPackage,
): Promise<BellResult<GlobalUpdateUpdated | GlobalUpdateUnchanged>> =>
{
  // Anew for each package, since the update of the one before may have given a command name away.
  const records = await run.context.keptPrograms.loadKeptPackages();

  if (!records.success)
  {
    return records;
  }

  const update = await loadPackageUpdate(run, {
    records: records.value,
    vacatedLinkPaths: [],
    keptPackage: keptPackage,
  });

  if (!update.success)
  {
    return update;
  }

  const outcome = await keepPackagePrograms({
    ...update.value,
    changes: changes,
    confirmedCallText: formatPackageCall({
      context: run.context,
      commandText: UPDATE_COMMAND_TEXT,
      options: { compiler: run.compilerFolderPath, yes: true },
      name: keptPackage.name,
      version: null,
    }),
  });

  if (!outcome.success)
  {
    return outcome;
  }

  const { name, version, commands } = outcome.value.keptPackage;
  const fixes = getReleaseAgeFixes(update.value.loaded.resolved);

  return {
    success: true,
    value: outcome.value.isChanged
      ? {
        ...outcome.value.localBuild,
        outcome: 'updated',
        name: name,
        previousVersion: keptPackage.version,
        version: version,
        ...fixes,
        commands: commands,
        removedCommands: outcome.value.removedCommands,
      }
      : { outcome: 'unchanged', name: name, version: version, ...fixes, commands: commands },
  };
};

const updateRecord = async (
  run: UpdateRun,
  changes: KeptPackageChanges,
  record: KeptPackageRecord,
): Promise<GlobalUpdate> =>
{
  const updated = record.keptPackage.success
    ? await updateKeptPackage(run, changes, record.keptPackage.value)
    : record.keptPackage;

  return updated.success
    ? updated.value
    : { outcome: 'failed', name: record.name, error: updated.error };
};

const updatePackages = (
  run: UpdateRun,
  selection: UpdateSelection,
): Promise<BellResult<UpdateGlobalResult>> =>
{
  const { keptPrograms } = run.context;

  return keptPrograms.runExclusively(async (changes) =>
  {
    const records = await keptPrograms.loadKeptPackages();

    if (!records.success)
    {
      return records;
    }

    const recordsToUpdate = findRecordsToUpdate(records.value, selection);

    if (!recordsToUpdate.success)
    {
      return recordsToUpdate;
    }

    const updates: GlobalUpdate[] = [];

    // One after another, since each may ask a question.
    for (const record of recordsToUpdate.value)
    {
      updates.push(await updateRecord(run, changes, record));
    }

    return { success: true, value: { isDryRun: false, packages: updates } };
  });
};

const toForeseenUpdate = (planned: PlannedUpdate): ForeseenGlobalUpdate =>
{
  if (planned.kind === 'failed')
  {
    return { outcome: 'failed', name: planned.name, error: planned.error };
  }

  const { keptPackage, loaded, plan, foreseen } = planned;
  const { version } = loaded.resolved.version;
  const fixes = getReleaseAgeFixes(loaded.resolved);

  return plan.isChanged
    ? {
      outcome: 'updated',
      name: keptPackage.name,
      previousVersion: keptPackage.version,
      version: version,
      ...fixes,
      ...foreseen.localBuild,
      commands: foreseen.commands,
      removedCommands: foreseen.removedCommands,
      needsConfirmation: plan.needsConfirmation,
    }
    : { outcome: 'unchanged', name: keptPackage.name, version: version, ...fixes, commands: foreseen.commands };
};

const foreseeUpdates = async (
  run: UpdateRun,
  selection: UpdateSelection,
): Promise<BellResult<UpdateGlobalResult>> =>
{
  const planned = await planKeptPackageUpdates(run, selection);

  if (!planned.success)
  {
    return planned;
  }

  const ready = planned.value.filter((update) => update.kind === 'ready');

  // A dry run brings no program, so no other code names the fixes.
  for (const update of ready)
  {
    reportReleaseAgeFixes(run.context, update.loaded.resolved);
  }

  for (const leftPath of ready.flatMap((update) => update.foreseen.leftPaths))
  {
    run.context.report({
      kind: 'notice',
      text: `bell would leave ${leftPath} as it is, since it is no link of bell any more`,
    });
  }

  return { success: true, value: { isDryRun: true, packages: planned.value.map(toForeseenUpdate) } };
};

const buildUpdateBlock = (update: GlobalUpdate): Block =>
{
  switch (update.outcome)
  {
    case 'updated':
    {
      const packageText = formatPackageVersionDisplayName(update.name, update.version);

      return buildStatus({
        state: 'done',
        title: update.previousVersion === update.version
          ? `Updated the commands of ${packageText}`
          : `Updated ${formatPackageMove({ name: update.name, from: update.previousVersion, to: update.version })}`,
        lines: listRemovedLines(update.removedCommands),
        body: [buildCommandTable(update.commands)],
      });
    }
    case 'unchanged':
      return buildStatus({
        state: 'done',
        title: `${formatPackageVersionDisplayName(update.name, update.version)} is up to date`,
        body: [buildCommandTable(update.commands)],
      });
    case 'failed':
      return buildFailedPackageBlock(`Could not update ${formatPackageDisplayName(update.name)}`, update.error);
  }
};

const buildForeseenTable = (commands: PlannedCommand[]): Block =>
{
  return {
    kind: 'table',
    header: null,
    rows: commands.map((command) =>
    {
      return [...listCommandCells(command), command.change === 'unchanged' ? buildAside('unchanged') : command.change];
    }),
  };
};

const buildForeseenBlock = (update: ForeseenGlobalUpdate): Block =>
{
  switch (update.outcome)
  {
    case 'updated':
    {
      const packageText = formatPackageVersionDisplayName(update.name, update.version);
      const moveText = formatPackageMove({ name: update.name, from: update.previousVersion, to: update.version });

      return buildStatus({
        state: 'done',
        title: update.previousVersion === update.version
          ? `An update would change the commands of ${packageText}`
          : `An update would move ${moveText}`,
        lines: [
          ...(update.removedCommands.length === 0 ? [] : [`It would remove ${update.removedCommands.join(', ')}`]),
          ...(update.needsConfirmation
            ? [parseProse(`It would ask whether to allow code of ${packageText}, unless the call holds \`--yes\``)]
            : []),
        ],
        body: [buildForeseenTable(update.commands)],
      });
    }
    case 'unchanged':
      return buildStatus({
        state: 'done',
        title: `${formatPackageVersionDisplayName(update.name, update.version)} is up to date`,
        body: [buildForeseenTable(update.commands)],
      });
    case 'failed':
      return buildFailedPackageBlock(`An update of ${formatPackageDisplayName(update.name)} would fail`, update.error);
  }
};

const buildForeseenBlocks = (updates: ForeseenGlobalUpdate[]): Block[] =>
{
  const changed = updates.filter((update) => update.outcome === 'updated');

  return [...updates.map(buildForeseenBlock), ...listUpdateSteps(changed)];
};

export const updateGlobalCommand: Command<'update -g', UpdateGlobalResult> = {
  run: async (input, context) =>
  {
    const { usage } = commandCatalogue['update -g'];
    const names = parseReleasedNames(input.positionals, usage);

    if (!names.success)
    {
      return names;
    }

    const compiler = parseKeptCompilerPath('update -g', context, input.options.compiler);

    if (!compiler.success)
    {
      return compiler;
    }

    const run = buildUpdateRun(context, {
      compilerFolderPath: compiler.value,
      isConfirmed: input.options.yes,
      isDryRun: input.options['dry-run'],
    });
    const selection = { names: names.value, usage: usage };

    return input.options['dry-run'] ? foreseeUpdates(run, selection) : updatePackages(run, selection);
  },
  blocks: (result) =>
  {
    if (result.packages.length === 0)
    {
      return [nothingKeptBlock];
    }

    return result.isDryRun ? buildForeseenBlocks(result.packages) : result.packages.map(buildUpdateBlock);
  },
  exitStatus: (result) =>
  {
    return result.packages.some((update: GlobalUpdate | ForeseenGlobalUpdate) => update.outcome === 'failed') ? 1 : 0;
  },
};
