import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageName, ProgramName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import { commandCatalogue } from '@rattlebell/contract/commands';
import { formatPackageDisplayName, formatPackageVersionDisplayName } from '@rattlebell/contract/names';
import { compareVersions } from '@rattlebell/contract/versions';

import type { Command, CommandContext } from '../command.ts';
import type { KeptCommand, KeptPackage, KeptPackageChanges, KeptPackageRecord } from '../lib/kept-programs.ts';
import type { Block } from '../output/blocks.ts';
import type { LoadDocument } from '../resolve/resolve.ts';
import type { LoadedPackage } from './published-program.ts';

import { buildStatus } from '../output/blocks.ts';
import { isVersionRefusalError } from '../resolve/published-package.ts';
import { buildRunDocumentLoader } from './install.ts';
import { keepPackagePrograms, loadPackageToKeep } from './keep-programs.ts';
import {
  buildCommandTable,
  buildFailedPackageBlock,
  listRemovedLines,
  nothingKeptBlock,
} from './kept-command-blocks.ts';
import { findKeptRecords } from './kept-package-search.ts';
import { formatPackageCall } from './published-program.ts';
import { parseReleasedNames } from './update.ts';

const COMMAND_TEXT = 'bell update -g';

type GlobalUpdateUpdated = {
  outcome: 'updated';
  name: PackageName;
  previousVersion: Version;
  version: Version;
  commands: KeptCommand[];
  removedCommands: ProgramName[];
};

type GlobalUpdateUnchanged = {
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

export type UpdateGlobalResult = {
  packages: GlobalUpdate[];
};

type UpdateRun = {
  context: CommandContext;
  changes: KeptPackageChanges;
  loadDocument: LoadDocument;
  isConfirmed: boolean;
};

// The newest version bell takes, or the kept one while that is newer: a prerelease is taken by its name alone, so it is
// not among the versions the newest one comes from. A kept version bell refuses by now, such as after a yank, gives way
// to what the search for the newest one answered: an older version, or its refusal.
const loadUpdatedPackage = async (run: UpdateRun, keptPackage: KeptPackage): Promise<BellResult<LoadedPackage>> =>
{
  const addCall = formatPackageCall({
    commandText: 'bell add -g',
    optionWords: [],
    registryUrl: run.context.registryUrl,
    name: keptPackage.name,
    version: null,
  });
  const loadVersion = (version: Version | null): Promise<BellResult<LoadedPackage>> =>
  {
    return loadPackageToKeep({
      context: run.context,
      loadDocument: run.loadDocument,
      keptPackage: keptPackage,
      name: keptPackage.name,
      version: version,
      // This command takes names alone.
      otherVersionFix: `Run \`${addCall}@<version>\` to take another version; \`bell info ${
        formatPackageDisplayName(keptPackage.name)
      }\` lists them.`,
      retryText: `\`${addCall}\``,
    });
  };
  const newest = await loadVersion(null);
  const isNewestTheAnswer = newest.success
    ? compareVersions(newest.value.resolved.version.version, keptPackage.version) >= 0
    : !isVersionRefusalError(newest.error);

  if (isNewestTheAnswer)
  {
    return newest;
  }

  const kept = await loadVersion(keptPackage.version);

  return !kept.success && isVersionRefusalError(kept.error) ? newest : kept;
};

const updateKeptPackage = async (
  run: UpdateRun,
  keptPackage: KeptPackage,
): Promise<BellResult<GlobalUpdateUpdated | GlobalUpdateUnchanged>> =>
{
  // Anew for each package, since the update of the one before may have given a command name away.
  const records = await run.context.keptPrograms.loadKeptPackages();

  if (!records.success)
  {
    return records;
  }

  const loaded = await loadUpdatedPackage(run, keptPackage);

  if (!loaded.success)
  {
    return loaded;
  }

  const outcome = await keepPackagePrograms({
    context: run.context,
    changes: run.changes,
    records: records.value,
    keptPackage: keptPackage,
    loaded: loaded.value,
    requestedPrograms: keptPackage.requestedPrograms,
    // Without a version, bell add -g would take the kept one.
    suggestedVersion: loaded.value.resolved.version.version,
    isConfirmed: run.isConfirmed,
    commandText: COMMAND_TEXT,
    confirmedCallText: formatPackageCall({
      commandText: COMMAND_TEXT,
      optionWords: ['--yes'],
      registryUrl: run.context.registryUrl,
      name: keptPackage.name,
      version: null,
    }),
  });

  if (!outcome.success)
  {
    return outcome;
  }

  const { name, version, commands } = outcome.value.keptPackage;

  return {
    success: true,
    value: outcome.value.isChanged
      ? {
        outcome: 'updated',
        name: name,
        previousVersion: keptPackage.version,
        version: version,
        commands: commands,
        removedCommands: outcome.value.removedCommands,
      }
      : { outcome: 'unchanged', name: name, version: version, commands: commands },
  };
};

const updateRecord = async (run: UpdateRun, record: KeptPackageRecord): Promise<GlobalUpdate> =>
{
  const updated = record.keptPackage.success
    ? await updateKeptPackage(run, record.keptPackage.value)
    : record.keptPackage;

  return updated.success
    ? updated.value
    : { outcome: 'failed', name: record.name, error: updated.error };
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
          : `Updated ${formatPackageDisplayName(update.name)} ${update.previousVersion} → ${update.version}`,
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

export const updateGlobalCommand: Command<'update -g', UpdateGlobalResult> = {
  run: async (input, context) =>
  {
    const { usage } = commandCatalogue['update -g'];
    const names = parseReleasedNames(input.positionals, usage);

    if (!names.success)
    {
      return names;
    }

    return context.keptPrograms.runExclusively(async (changes) =>
    {
      const records = await context.keptPrograms.loadKeptPackages();

      if (!records.success)
      {
        return records;
      }

      const recordsToUpdate = names.value === null
        ? records
        : findKeptRecords({ records: records.value, names: names.value, usage: usage });

      if (!recordsToUpdate.success)
      {
        return recordsToUpdate;
      }

      const run: UpdateRun = {
        context: context,
        changes: changes,
        loadDocument: buildRunDocumentLoader(context),
        isConfirmed: input.options.yes,
      };
      const updates: GlobalUpdate[] = [];

      // One after another, since each may ask a question.
      for (const record of recordsToUpdate.value)
      {
        updates.push(await updateRecord(run, record));
      }

      return { success: true, value: { packages: updates } };
    });
  },
  blocks: (result) => result.packages.length === 0 ? [nothingKeptBlock] : result.packages.map(buildUpdateBlock),
  exitStatus: (result) => result.packages.some((update) => update.outcome === 'failed') ? 1 : 0,
};
