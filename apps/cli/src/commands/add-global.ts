import { dirname } from 'node:path';

import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageName, ProgramName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import { commandCatalogue } from '@rattlebell/contract/commands';
import { collectResults } from '@rattlebell/contract/errors';
import { formatPackageDisplayName, formatPackageVersionDisplayName } from '@rattlebell/contract/names';
import { compareVersions } from '@rattlebell/contract/versions';

import type { Command, CommandContext } from '../command.ts';
import type { KeptCommand, KeptPackage, KeptPackageChanges, RequestedPrograms } from '../lib/kept-programs.ts';
import type { PackageArgument } from '../lib/package-arguments.ts';
import type { CallOptions } from '../lib/shell-arguments.ts';
import type { ResolvedPackage } from '../resolve/published-package.ts';
import type { LoadDocument } from '../resolve/resolve.ts';

import { isCommandFolderOnPath } from '../lib/command-links.ts';
import { formatPackageCall, parsePackageArgument } from '../lib/package-arguments.ts';
import { quotePosixShellText } from '../lib/shell-arguments.ts';
import { buildNote, buildStatus } from '../output/blocks.ts';
import { formatKeptUpdateCall } from '../resolve/kept-programs.ts';
import { resolvePublishedPackage } from '../resolve/published-package.ts';
import { choosePublishedProgram } from '../resolve/published-program.ts';
import { buildProjectlessContext } from '../resolve/version-refusals.ts';
import { buildRunDocumentLoader } from './install.ts';
import { keepPackagePrograms, loadPackageToKeep } from './keep-programs.ts';
import { buildCommandTable, listRemovedLines } from './kept-command-blocks.ts';

const COMMAND_TEXT = 'bell add -g';

export type AddGlobalResult = {
  name: PackageName;
  version: Version;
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
const formatKeptVersionFix = (keptPackage: KeptPackage): string =>
{
  return `Run \`${
    formatKeptUpdateCall(keptPackage)
  }\` to move the package to the newest version bell takes, or name another version behind an @. The commands stay as they are until then.`;
};

const reportNewerVersion = async (params: {
  context: CommandContext;
  loadDocument: LoadDocument;
  keptPackage: KeptPackage;
}): Promise<void> =>
{
  const newest = await resolvePublishedPackage({
    name: params.keptPackage.name,
    version: null,
    otherVersionFix: null,
    loadDocument: params.loadDocument,
    context: buildProjectlessContext({ now: params.context.now(), young: { kind: 'wait' }, ageMetVersions: {} }),
  });

  if (newest.success && compareVersions(newest.value.version.version, params.keptPackage.version) > 0)
  {
    params.context.report({
      kind: 'notice',
      text: `${
        formatPackageDisplayName(params.keptPackage.name)
      } stays at the kept version ${params.keptPackage.version}; \`${
        formatKeptUpdateCall(params.keptPackage)
      }\` moves it to ${newest.value.version.version}`,
    });
  }
};

const settleRequestedPrograms = (params: {
  resolved: ResolvedPackage;
  keptPackage: KeptPackage | null;
  wantedName: string | null;
  formatCall: (name: ProgramName) => string;
}): BellResult<RequestedPrograms> =>
{
  if (params.wantedName === null)
  {
    return { success: true, value: { kind: 'every' } };
  }

  const chosen = choosePublishedProgram(params);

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
  changes: KeptPackageChanges;
  argument: PackageArgument;
  wantedName: string | null;
  isConfirmed: boolean;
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
  const loaded = await loadPackageToKeep({
    context: params.context,
    loadDocument: loadDocument,
    keptPackage: keptPackage,
    name: params.argument.name,
    version: wantedVersion,
    otherVersionFix: keptPackage === null ? null : formatKeptVersionFix(keptPackage),
    retryText: 'the same command again',
  });

  if (!loaded.success)
  {
    return loaded;
  }

  if (params.argument.version === null && keptPackage !== null)
  {
    await reportNewerVersion({ context: params.context, loadDocument: loadDocument, keptPackage: keptPackage });
  }

  const formatAddCall = (options: CallOptions): string =>
  {
    return formatPackageCall({
      context: params.context,
      commandText: COMMAND_TEXT,
      options: options,
      name: params.argument.name,
      version: params.argument.version,
    });
  };
  const requestedPrograms = settleRequestedPrograms({
    resolved: loaded.value.resolved,
    keptPackage: keptPackage,
    wantedName: params.wantedName,
    formatCall: (programName) => formatAddCall({ bin: programName }),
  });

  if (!requestedPrograms.success)
  {
    return requestedPrograms;
  }

  const outcome = await keepPackagePrograms({
    context: params.context,
    changes: params.changes,
    records: records.value,
    keptPackage: keptPackage,
    loaded: loaded.value,
    requestedPrograms: requestedPrograms.value,
    // A suggested call may stand behind `bell remove -g`, after which nothing holds the kept version any more.
    suggestedVersion: wantedVersion,
    isConfirmed: params.isConfirmed,
    commandText: COMMAND_TEXT,
    confirmedCallText: formatAddCall({ yes: true, bin: params.wantedName }),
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

export const addGlobalCommand: Command<'add -g', AddGlobalResult> = {
  run: async (input, context) =>
  {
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
        argument: argument.value,
        wantedName: input.options.bin,
        isConfirmed: input.options.yes,
      });
    });
  },
  blocks: (result) =>
  {
    // A command from before a change of RATTLEBELL_BIN_DIR stands in the folder of then.
    const isFolderUsed = result.commands.some((command) => dirname(command.path) === result.commandFolder);

    return [
      buildStatus({
        state: 'done',
        title: outcomeTitles[result.outcome](formatPackageVersionDisplayName(result.name, result.version)),
        lines: listRemovedLines(result.removedCommands),
        body: [buildCommandTable(result.commands)],
      }),
      ...(isFolderUsed && !result.isCommandFolderOnPath
        ? [
          buildStatus({
            state: 'attention',
            title: `${result.commandFolder} is not in your PATH. Add this line to the startup file of your shell`,
            body: [
              buildNote([{
                role: 'input',
                text: `export PATH=${quotePosixShellText(result.commandFolder)}:"$PATH"`,
              }]),
            ],
          }),
        ]
        : []),
    ];
  },
};
