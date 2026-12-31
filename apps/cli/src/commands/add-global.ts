import { dirname } from 'node:path';

import type { CommandCatalogue } from '@rattlebell/contract/commands';
import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageName, ProgramName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';
import type { YoungVersionRule } from '@rattlebell/resolver/version-refusals';

import { commandCatalogue } from '@rattlebell/contract/commands';
import { collectResults } from '@rattlebell/contract/errors';
import { formatPackageDisplayName, formatPackageVersionDisplayName } from '@rattlebell/contract/names';
import { compareVersions } from '@rattlebell/contract/versions';
import { buildYoungVersionRule } from '@rattlebell/resolver/version-refusals';

import type { Command, CommandContext, CommandOptionValues } from '../command.ts';
import type { KeptCommand, KeptPackage, KeptPackageChanges, RequestedPrograms } from '../lib/kept-programs.ts';
import type { PackageArgument } from '../lib/package-arguments.ts';
import type { CallOptions } from '../lib/shell-arguments.ts';
import type { ResolvedPackage } from '../resolve/published-package.ts';
import type { LoadDocument, ReleaseAgeFixes } from '../resolve/resolve.ts';
import type { LocalBuild } from './keep-programs.ts';
import type { TakenYoungVersion } from './published-program.ts';
import type { RestoreResult } from './restore-global.ts';

import { refuseArguments } from '../command.ts';
import { isCommandFolderOnPath } from '../lib/command-links.ts';
import { formatPackageCall, parsePackageArgument } from '../lib/package-arguments.ts';
import { findRegistryOption } from '../lib/registry.ts';
import { buildStatus } from '../output/blocks.ts';
import { formatKeptUpdateCall } from '../resolve/kept-programs.ts';
import { resolvePublishedPackage } from '../resolve/published-package.ts';
import { choosePublishedProgram } from '../resolve/published-program.ts';
import { buildRunDocumentLoader } from './install.ts';
import {
  buildKeptPackageContext,
  keepPackagePrograms,
  loadPackageToKeep,
  parseKeptCompilerPath,
} from './keep-programs.ts';
import { buildCommandTable, buildFolderNotOnPathBlock, listRemovedLines } from './kept-command-blocks.ts';
import { getReleaseAgeFixes, listTakenYoungVersions } from './published-program.ts';
import { buildRestoreBlocks, restorePrograms } from './restore-global.ts';

const COMMAND_TEXT = 'bell add -g';

export type AddGlobalResult = LocalBuild & ReleaseAgeFixes & {
  name: PackageName;
  version: Version;
  // By name, this one and those below it that are younger than 72 hours.
  youngVersions: TakenYoungVersion[];
  // updated: the package was kept already and changed.
  outcome: 'added' | 'updated' | 'unchanged';
  // All the package holds now, sorted by name.
  commands: KeptCommand[];
  removedCommands: ProgramName[];
  commandFolder: string;
  isCommandFolderOnPath: boolean;
};

const parseAddArgument = (positionals: string[]): BellResult<PackageArgument> =>
{
  const argument = parsePackageArgument(positionals, commandCatalogue['add -g'].usage);

  if (argument.success || positionals.length > 0)
  {
    return argument;
  }

  // bell install -g without a name is most likely meant for the project.
  return {
    success: false,
    error: { ...argument.error, fix: `${argument.error.fix} \`bell install\` without -g installs the project.` },
  };
};

// A call without a version takes the kept one, so that is no way to another version of a kept package.
const formatKeptVersionFix = (keptPackage: KeptPackage, compilerFolderPath: string | null): string =>
{
  return `Run \`${
    formatKeptUpdateCall(keptPackage, compilerFolderPath)
  }\` to move the package to the newest version bell takes, or name another version behind an @. The commands stay as they are until then.`;
};

type NewerVersionLook = {
  context: CommandContext;
  compilerFolderPath: string | null;
  loadDocument: LoadDocument;
  keptPackage: KeptPackage;
};

// null where the rule lets in none that is newer than the kept one.
const findNewerVersion = async (
  params: NewerVersionLook,
  young: YoungVersionRule,
): Promise<Version | null> =>
{
  const newest = await resolvePublishedPackage({
    name: params.keptPackage.name,
    version: null,
    otherVersionFix: null,
    loadDocument: params.loadDocument,
    context: buildKeptPackageContext({ context: params.context, keptPackage: params.keptPackage, young: young }),
  });

  return newest.success && compareVersions(newest.value.version.version, params.keptPackage.version) > 0
    ? newest.value.version.version
    : null;
};

const reportNewerVersion = async (
  params: NewerVersionLook & {
    isYoungTaken: boolean;
    // The call that moves the package to a version an update leaves out for its age.
    formatYoungCall: (version: Version) => string;
  },
): Promise<void> =>
{
  const updateVersion = await findNewerVersion(params, { kind: 'wait' });
  const newestVersion = params.isYoungTaken ? await findNewerVersion(params, { kind: 'take' }) : updateVersion;

  if (newestVersion === null)
  {
    return;
  }

  const callText = newestVersion === updateVersion
    ? formatKeptUpdateCall(params.keptPackage, params.compilerFolderPath)
    : params.formatYoungCall(newestVersion);

  params.context.report({
    kind: 'notice',
    text: `${
      formatPackageDisplayName(params.keptPackage.name)
    } stays at the kept version ${params.keptPackage.version}; \`${callText}\` moves it to ${newestVersion}`,
  });
};

const settleRequestedPrograms = (params: {
  resolved: ResolvedPackage;
  keptPackage: KeptPackage | null;
  wantedName: string | null;
  // The value of --registry a suggested call needs.
  registry: string | null;
  formatCall: (name: ProgramName) => string;
}): BellResult<RequestedPrograms> =>
{
  if (params.wantedName === null)
  {
    return { success: true, value: { kind: 'every' } };
  }

  const chosen = choosePublishedProgram({ ...params, keptArgumentsClause: '' });

  if (!chosen.success)
  {
    return chosen;
  }

  const kept = params.keptPackage?.requestedPrograms ?? { kind: 'named', names: [] };

  return {
    success: true,
    value: kept.kind === 'every' ? kept : { kind: 'named', names: [...new Set([...kept.names, chosen.value])] },
  };
};

const addPackagePrograms = async (params: {
  context: CommandContext;
  compilerFolderPath: string | null;
  changes: KeptPackageChanges;
  argument: PackageArgument;
  options: CommandOptionValues<CommandCatalogue['add -g']['options']>;
}): Promise<BellResult<AddGlobalResult>> =>
{
  const records = await params.context.keptPrograms.loadKeptPackages();

  if (!records.success)
  {
    return records;
  }

  const own = records.value.find((record) => record.name === params.argument.name);

  if (own !== undefined && !own.keptPackage.success)
  {
    return own.keptPackage;
  }

  const keptPackages = collectResults(records.value.map((record) => record.keptPackage));

  // Nobody can tell which command names a broken record holds.
  if (!keptPackages.success)
  {
    return keptPackages;
  }

  const keptPackage = keptPackages.value.find((candidate) => candidate.name === params.argument.name) ?? null;
  const wantedVersion = params.argument.version ?? keptPackage?.version ?? null;
  const loadDocument = buildRunDocumentLoader(params.context);
  // COMMAND_TEXT says --global already.
  const callOptions: CallOptions = { ...params.options, global: false };
  const formatAddCall = (options: CallOptions, version: Version | null): string =>
  {
    return formatPackageCall({
      context: params.context,
      commandText: COMMAND_TEXT,
      options: options,
      name: params.argument.name,
      version: version,
    });
  };
  const loaded = await loadPackageToKeep({
    context: params.context,
    compilerFolderPath: params.compilerFolderPath,
    loadDocument: loadDocument,
    keptPackage: keptPackage,
    young: buildYoungVersionRule({
      isYoungTaken: params.options['allow-young'],
      takingCallText: `\`${formatAddCall({ ...callOptions, 'allow-young': true }, params.argument.version)}\``,
    }),
    name: params.argument.name,
    version: wantedVersion,
    otherVersionFix: keptPackage === null ? null : formatKeptVersionFix(keptPackage, params.compilerFolderPath),
    retryText: 'the same command again',
  });

  if (!loaded.success)
  {
    return loaded;
  }

  if (params.argument.version === null && keptPackage !== null)
  {
    await reportNewerVersion({
      context: params.context,
      compilerFolderPath: params.compilerFolderPath,
      loadDocument: loadDocument,
      keptPackage: keptPackage,
      isYoungTaken: params.options['allow-young'],
      // Without --yes, which was given for another version.
      formatYoungCall: (version) => formatAddCall({ ...callOptions, yes: false }, version),
    });
  }

  const requestedPrograms = settleRequestedPrograms({
    resolved: loaded.value.resolved,
    keptPackage: keptPackage,
    wantedName: params.options.bin,
    registry: findRegistryOption(params.context),
    formatCall: (programName) => formatAddCall({ ...callOptions, bin: programName }, params.argument.version),
  });

  if (!requestedPrograms.success)
  {
    return requestedPrograms;
  }

  const outcome = await keepPackagePrograms({
    context: params.context,
    compilerFolderPath: params.compilerFolderPath,
    changes: params.changes,
    records: records.value,
    keptPackage: keptPackage,
    loaded: loaded.value,
    requestedPrograms: requestedPrograms.value,
    // A suggested call may stand behind `bell remove -g`, after which nothing holds the kept version any more.
    suggestedVersion: wantedVersion,
    isConfirmed: params.options.yes,
    commandText: COMMAND_TEXT,
    confirmedCallText: formatAddCall({ ...callOptions, yes: true }, params.argument.version),
  });

  if (!outcome.success)
  {
    return outcome;
  }

  const changedOutcome = keptPackage === null ? 'added' : 'updated';

  return {
    success: true,
    value: {
      name: params.argument.name,
      version: outcome.value.keptPackage.version,
      youngVersions: listTakenYoungVersions(loaded.value.resolved),
      ...getReleaseAgeFixes(loaded.value.resolved),
      ...outcome.value.localBuild,
      outcome: outcome.value.isChanged ? changedOutcome : 'unchanged',
      commands: outcome.value.keptPackage.commands,
      removedCommands: outcome.value.removedCommands,
      commandFolder: params.context.commandFolderPath,
      isCommandFolderOnPath: isCommandFolderOnPath(
        params.context.commandFolderPath,
        params.context.env['PATH'] ?? '',
      ),
    },
  };
};

const outcomeTitles: Record<AddGlobalResult['outcome'], (packageText: string) => string> = {
  added: (packageText) => `Added the commands of ${packageText}`,
  updated: (packageText) => `Updated the commands of ${packageText}`,
  unchanged: (packageText) => `The commands of ${packageText} stand already`,
};

export const addGlobalCommand: Command<'add -g', AddGlobalResult | RestoreResult> = {
  run: async (input, context) =>
  {
    const compiler = parseKeptCompilerPath('add -g', context, input.options.compiler);

    if (!compiler.success)
    {
      return compiler;
    }

    if (input.options.from !== null)
    {
      if (input.positionals.length > 0 || input.options.bin !== null || input.options.from === '')
      {
        return refuseArguments('add -g', 'Give --from a file without a package name or --bin.');
      }

      return restorePrograms({
        context: context,
        compilerFolderPath: compiler.value,
        from: input.options.from,
        isConfirmed: input.options.yes,
        isYoungTaken: input.options['allow-young'],
      });
    }

    const argument = parseAddArgument(input.positionals);

    if (!argument.success)
    {
      return argument;
    }

    return context.keptPrograms.runExclusively((changes) =>
    {
      return addPackagePrograms({
        context: context,
        changes: changes,
        compilerFolderPath: compiler.value,
        argument: argument.value,
        options: input.options,
      });
    });
  },
  blocks: (result) =>
  {
    if ('packages' in result)
    {
      return buildRestoreBlocks(result);
    }

    // A command from before a change of RATTLEBELL_BIN_DIR stands in the folder of then.
    const isFolderUsed = result.commands.some((command) => dirname(command.path) === result.commandFolder);

    return [
      buildStatus({
        state: 'done',
        title: outcomeTitles[result.outcome](formatPackageVersionDisplayName(result.name, result.version)),
        lines: listRemovedLines(result.removedCommands),
        body: [buildCommandTable(result.commands)],
      }),
      ...(isFolderUsed && !result.isCommandFolderOnPath ? [buildFolderNotOnPathBlock(result.commandFolder)] : []),
    ];
  },
  exitStatus: (result) => 'packages' in result && result.packages.some((entry) => entry.outcome === 'failed') ? 1 : 0,
};
