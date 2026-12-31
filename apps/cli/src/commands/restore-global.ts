import { dirname, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { ProgramName } from '@rattlebell/contract/names';
import type { YoungVersionRule } from '@rattlebell/resolver/version-refusals';

import { collectResults } from '@rattlebell/contract/errors';
import { formatPackageVersionDisplayName } from '@rattlebell/contract/names';
import { buildYoungVersionRule } from '@rattlebell/resolver/version-refusals';

import type { CommandContext } from '../command.ts';
import type { KeptPackage, KeptPackageChanges, RequestedPrograms } from '../lib/kept-programs.ts';
import type { ExportedPackage } from '../lib/program-transfer.ts';
import type { Block } from '../output/blocks.ts';
import type { LoadDocument } from '../resolve/resolve.ts';
import type { LocalBuild } from './keep-programs.ts';
import type { AdvisoryFixes } from './published-program.ts';

import { isCommandFolderOnPath } from '../lib/command-links.ts';
import { loadProgramExport } from '../lib/program-transfer.ts';
import { findRegistryOption } from '../lib/registry.ts';
import { listOptionWords } from '../lib/shell-arguments.ts';
import { buildNote, buildStatus } from '../output/blocks.ts';
import { selectRequestedPrograms } from '../resolve/kept-programs.ts';
import { listPublishedProgramNames } from '../resolve/published-program.ts';
import { buildRunDocumentLoader } from './install.ts';
import { keepPackagePrograms, loadPackageToKeep } from './keep-programs.ts';
import { buildCommandTable, buildFailedPackageBlock, buildFolderNotOnPathBlock } from './kept-command-blocks.ts';
import { isKeptPackageWhole, listKeptPackages } from './ls-global.ts';
import { getAdvisoryFixes } from './published-program.ts';

// An unchanged package names no fix, since bell asks the registry nothing about it.
type RestoredPackage = LocalBuild & AdvisoryFixes & Pick<KeptPackage, 'name' | 'version' | 'commands'> & {
  outcome: 'added' | 'unchanged' | 'repaired';
  dependenciesChanged: boolean;
  // Only a proved file can be compared on the two machines.
  changedProvedFiles: ProgramName[];
};

type RestoreFailure = Pick<ExportedPackage, 'name' | 'version'> & { outcome: 'failed'; error: BellError; };

export type RestoreResult = {
  packages: (RestoredPackage | RestoreFailure)[];
  commandFolder: string;
  isCommandFolderOnPath: boolean;
};

type RestoreRun = {
  context: CommandContext;
  compilerFolderPath: string | null;
  changes: KeptPackageChanges;
  loadDocument: LoadDocument;
  young: YoungVersionRule;
  isConfirmed: boolean;
  confirmedCallText: string;
};

const sameRequest = (left: RequestedPrograms, right: RequestedPrograms): boolean =>
{
  return left.kind === 'every'
    ? right.kind === 'every'
    : right.kind === 'named' && isDeepStrictEqual(new Set(left.names), new Set(right.names));
};

const sameNames = (names: ProgramName[], wanted: ExportedPackage): boolean =>
{
  return names.length === wanted.programs.length && wanted.programs.every((program) => names.includes(program.name));
};

const restored = (params: {
  wanted: ExportedPackage;
  kept: KeptPackage;
  outcome: RestoredPackage['outcome'];
  localBuild: LocalBuild;
  fixes: AdvisoryFixes;
}): BellResult<RestoredPackage> =>
{
  const changedProvedFiles = params.kept.commands.filter((command) =>
  {
    const previous = params.wanted.programs.find((program) => program.name === command.name);

    return command.origin === 'proved' && previous?.origin === 'proved' && previous.integrity !== command.integrity;
  });

  return {
    success: true,
    value: {
      name: params.kept.name,
      version: params.kept.version,
      commands: params.kept.commands,
      ...params.localBuild,
      ...params.fixes,
      outcome: params.outcome,
      dependenciesChanged: !isDeepStrictEqual(params.kept.dependencies, params.wanted.dependencies),
      changedProvedFiles: changedProvedFiles.map((command) => command.name),
    },
  };
};

const restorePackage = async (run: RestoreRun, wanted: ExportedPackage): Promise<BellResult<RestoredPackage>> =>
{
  const { context } = run;
  // An earlier entry may have taken a command, even in a run that did not finish.
  const records = await context.keptPrograms.loadKeptPackages();

  if (!records.success)
  {
    return records;
  }

  const kept = collectResults(records.value.map((record) => record.keptPackage));

  if (!kept.success)
  {
    return kept;
  }

  const current = kept.value.find((entry) => entry.name === wanted.name) ?? null;

  if (current !== null)
  {
    if (
      current.registryUrl !== wanted.registryUrl || current.version !== wanted.version
      || !sameRequest(current.requestedPrograms, wanted.requestedPrograms)
      || !sameNames(current.commands.map((command) => command.name), wanted)
    )
    {
      return {
        success: false,
        error: {
          code: 'invalid-request',
          message: `${
            formatPackageVersionDisplayName(current.name, current.version)
          } is already kept from ${current.registryUrl} with the commands ${
            current.commands.map((command) => command.name).join(', ')
          }.`,
          fix:
            'Check the existing choice with `bell ls -g`. Remove it first with `bell remove -g` only if you want to replace it.',
        },
      };
    }

    const [listed] = await listKeptPackages(context, [{
      name: current.name,
      keptPackage: { success: true, value: current },
    }]);

    if (listed !== undefined && isKeptPackageWhole(listed))
    {
      return restored({
        wanted: wanted,
        kept: current,
        outcome: 'unchanged',
        localBuild: {},
        fixes: { youngFixes: [], waitingFixes: [] },
      });
    }
  }

  // The file can say where a package came from. Only the caller chooses a registry to contact.
  if (wanted.registryUrl !== context.registryUrl)
  {
    return {
      success: false,
      error: {
        code: 'registry-mismatch',
        message:
          `The export names ${wanted.registryUrl} for this package, and this call takes packages from ${context.registryUrl}.`,
        fix: `Check the origin and run the same command with ${
          listOptionWords({ registry: wanted.registryUrl }).join(' ')
        } to restore packages from there.`,
      },
    };
  }

  const loaded = await loadPackageToKeep({
    context: context,
    compilerFolderPath: run.compilerFolderPath,
    loadDocument: run.loadDocument,
    keptPackage: current,
    young: run.young,
    name: wanted.name,
    version: wanted.version,
    otherVersionFix: null,
    retryText: 'the same command again',
  });

  if (!loaded.success)
  {
    return loaded;
  }

  const names = listPublishedProgramNames({ resolved: loaded.value.resolved, registry: findRegistryOption(context) });

  if (!names.success)
  {
    return names;
  }

  if (!sameNames(selectRequestedPrograms(wanted.requestedPrograms, names.value), wanted))
  {
    return {
      success: false,
      error: {
        code: 'invalid-request',
        message: 'The programs of this version do not match the commands in the export.',
        fix: 'Check the export and choose the programs to keep with `bell add -g --bin <program> <name>`.',
      },
    };
  }

  const outcome = await keepPackagePrograms({
    context: context,
    compilerFolderPath: run.compilerFolderPath,
    changes: run.changes,
    records: records.value,
    keptPackage: current,
    loaded: loaded.value,
    requestedPrograms: wanted.requestedPrograms,
    suggestedVersion: wanted.version,
    isConfirmed: run.isConfirmed,
    commandText: 'bell add -g',
    confirmedCallText: run.confirmedCallText,
  });

  return outcome.success
    ? restored({
      wanted: wanted,
      kept: outcome.value.keptPackage,
      outcome: current === null ? 'added' : 'repaired',
      localBuild: outcome.value.localBuild,
      fixes: getAdvisoryFixes(loaded.value.resolved),
    })
    : outcome;
};

export const restorePrograms = async (params: {
  context: CommandContext;
  compilerFolderPath: string | null;
  from: string;
  isConfirmed: boolean;
  isYoungTaken: boolean;
}): Promise<BellResult<RestoreResult>> =>
{
  const { context } = params;
  const file = await loadProgramExport(resolve(context.cwd, params.from));

  if (!file.success)
  {
    return file;
  }

  const packages: RestoreResult['packages'] = [];
  const result: RestoreResult = {
    packages: packages,
    commandFolder: context.commandFolderPath,
    isCommandFolderOnPath: isCommandFolderOnPath(context.commandFolderPath, context.env['PATH'] ?? ''),
  };

  if (file.value.packages.length === 0)
  {
    return { success: true, value: result };
  }

  const options = { from: params.from, compiler: params.compilerFolderPath, registry: findRegistryOption(context) };
  const youngCall = listOptionWords({ ...options, 'allow-young': true });
  const confirmedCall = listOptionWords({ ...options, 'allow-young': params.isYoungTaken, 'yes': true });

  return context.keptPrograms.runExclusively(async (changes) =>
  {
    const run: RestoreRun = {
      context: context,
      compilerFolderPath: params.compilerFolderPath,
      changes: changes,
      loadDocument: buildRunDocumentLoader(context),
      young: buildYoungVersionRule({
        isYoungTaken: params.isYoungTaken,
        takingCallText: `\`bell add -g ${youngCall.join(' ')}\``,
      }),
      isConfirmed: params.isConfirmed,
      confirmedCallText: `bell add -g ${confirmedCall.join(' ')}`,
    };

    for (const wanted of file.value.packages)
    {
      const restoredPackage = await restorePackage(run, wanted);

      packages.push(
        restoredPackage.success ? restoredPackage.value : {
          outcome: 'failed',
          name: wanted.name,
          version: wanted.version,
          error: restoredPackage.error,
        },
      );
    }

    return { success: true, value: result };
  });
};

const outcomes = { added: 'Added', repaired: 'Repaired', unchanged: 'Already kept' };

export const buildRestoreBlocks = (result: RestoreResult): Block[] =>
{
  if (result.packages.length === 0)
  {
    return [buildNote('The export holds no programs')];
  }

  const blocks = result.packages.map((entry) =>
  {
    const title = formatPackageVersionDisplayName(entry.name, entry.version);

    if (entry.outcome === 'failed')
    {
      return buildFailedPackageBlock(`Could not restore ${title}`, entry.error);
    }

    return buildStatus({
      state: 'done',
      title: `${outcomes[entry.outcome]} ${title}`,
      lines: [
        ...(entry.dependenciesChanged ? ['The versions below this package differ from the export'] : []),
        ...entry.changedProvedFiles.map((name) => `The proved file of ${name} differs from the export`),
      ],
      body: [buildCommandTable(entry.commands)],
    });
  });

  if (
    !result.isCommandFolderOnPath
    && result.packages.some((entry) =>
      entry.outcome !== 'failed' && entry.commands.some((command) => dirname(command.path) === result.commandFolder)
    )
  )
  {
    blocks.push(buildFolderNotOnPathBlock(result.commandFolder));
  }

  return blocks;
};
