import { dirname } from 'node:path';

import type { BellError, BellErrorCode, BellResult } from '@rattlebell/contract/errors';
import type { PackageName, ProgramName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import { commandCatalogue } from '@rattlebell/contract/commands';
import { collectResults } from '@rattlebell/contract/errors';
import { formatPackageDisplayName, formatPackageVersionDisplayName } from '@rattlebell/contract/names';
import { compareVersions } from '@rattlebell/contract/versions';

import type { Command, CommandContext } from '../command.ts';
import type { KeptCommand, KeptPackage, KeptPackageChanges, RequestedPrograms } from '../lib/kept-programs.ts';
import type { PackageArgument } from '../lib/package-arguments.ts';
import type { ResolvedPackage } from '../resolve/published-package.ts';
import type { LoadDocument } from '../resolve/resolve.ts';

import { isCommandFolderOnPath } from '../lib/command-links.ts';
import { parsePackageArgument } from '../lib/package-arguments.ts';
import { quotePosixShellText } from '../lib/shell-arguments.ts';
import { buildNote, buildStatus } from '../output/blocks.ts';
import { resolvePublishedPackage } from '../resolve/published-package.ts';
import { choosePublishedProgram } from '../resolve/published-program.ts';
import { buildRunDocumentLoader } from './install.ts';
import {
  buildCommandTable,
  formatUpdateCall,
  keepPackagePrograms,
  listRemovedLines,
  loadPackageToKeep,
} from './keep-programs.ts';
import { formatPackageCall } from './published-program.ts';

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

// What an install answers for a version it does not take.
const versionRefusalCodes: BellErrorCode[] = [
  'version-unsatisfied',
  'version-yanked',
  'version-not-accepted',
  'release-age-unmet',
  'resolution-conflict',
  'resolution-gave-up',
];

// The call named no version, so the fix to leave it out would lead nowhere.
const buildKeptVersionError = (context: CommandContext, name: PackageName, error: BellError): BellError =>
{
  return versionRefusalCodes.includes(error.code)
    ? {
      code: error.code,
      message: error.message,
      fix: `Run \`${
        formatUpdateCall(context.registryUrl, name)
      }\` to move the package to the newest version bell takes, or name a version behind an @. The commands stay as they are until then.`,
    }
    : error;
};

const reportNewerVersion = async (params: {
  context: CommandContext;
  loadDocument: LoadDocument;
  keptPackage: KeptPackage;
}): Promise<void> =>
{
  const { context, keptPackage } = params;
  const newest = await resolvePublishedPackage({
    name: keptPackage.name,
    version: null,
    loadDocument: params.loadDocument,
    now: context.now(),
  });

  if (newest.success && compareVersions(newest.value.version.version, keptPackage.version) > 0)
  {
    context.report({
      kind: 'notice',
      text: `${formatPackageDisplayName(keptPackage.name)} stays at the kept version ${keptPackage.version}; \`${
        formatUpdateCall(context.registryUrl, keptPackage.name)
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
  const { context } = params;
  const { name, version } = params.argument;
  const records = await context.keptPrograms.loadKeptPackages();

  if (!records.success)
  {
    return records;
  }

  const own = records.value.find((record) => record.name === name);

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

  const keptPackage = keptPackages.value.find((candidate) => candidate.name === name) ?? null;
  const loadDocument = buildRunDocumentLoader(context);
  const loaded = await loadPackageToKeep({
    context: context,
    loadDocument: loadDocument,
    keptPackage: keptPackage,
    name: name,
    version: version ?? keptPackage?.version ?? null,
    retryText: 'the same command again',
  });

  if (!loaded.success)
  {
    return version === null && keptPackage !== null
      ? { success: false, error: buildKeptVersionError(context, name, loaded.error) }
      : loaded;
  }

  if (version === null && keptPackage !== null)
  {
    await reportNewerVersion({ context: context, loadDocument: loadDocument, keptPackage: keptPackage });
  }

  const formatAddCall = (optionWords: string[]): string =>
  {
    return formatPackageCall({
      commandText: COMMAND_TEXT,
      optionWords: optionWords,
      registryUrl: context.registryUrl,
      name: name,
      version: version,
    });
  };
  const requestedPrograms = settleRequestedPrograms({
    resolved: loaded.value.resolved,
    keptPackage: keptPackage,
    wantedName: params.wantedName,
    formatCall: (programName) => formatAddCall(['--bin', programName]),
  });

  if (!requestedPrograms.success)
  {
    return requestedPrograms;
  }

  const outcome = await keepPackagePrograms({
    context: context,
    changes: params.changes,
    records: records.value,
    keptPackage: keptPackage,
    loaded: loaded.value,
    requestedPrograms: requestedPrograms.value,
    suggestedVersion: version,
    isConfirmed: params.isConfirmed,
    commandText: COMMAND_TEXT,
    confirmedCallText: formatAddCall(['--yes', ...(params.wantedName === null ? [] : ['--bin', params.wantedName])]),
  });

  if (!outcome.success)
  {
    return outcome;
  }

  const changedOutcome = keptPackage === null ? 'added' : 'updated';

  return {
    success: true,
    value: {
      name: name,
      version: outcome.value.keptPackage.version,
      outcome: outcome.value.isChanged ? changedOutcome : 'unchanged',
      commands: outcome.value.keptPackage.commands,
      removedCommands: outcome.value.removedCommands,
      commandFolder: context.commandFolderPath,
      isCommandFolderOnPath: isCommandFolderOnPath(context.commandFolderPath, context.env['PATH'] ?? ''),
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
