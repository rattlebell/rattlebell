import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import type { DependencyCombination } from '@rattlebell/contract/checks';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageName, ProgramName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { collectEachResult, collectResults } from '@rattlebell/contract/errors';
import { formatPackageDisplayName, formatPackageDisplayNames } from '@rattlebell/contract/names';

import type { CommandContext } from '../command.ts';
import type { CommandPlace } from '../lib/command-links.ts';
import type {
  KeptCommand,
  KeptPackage,
  KeptPackageChanges,
  KeptPackageRecord,
  RequestedPrograms,
} from '../lib/kept-programs.ts';
import type { Block, RichText } from '../output/blocks.ts';
import type {
  CommandLinkPlan,
  CommandLook,
  PackageInError,
  ProgramCalls,
  ReadyCommand,
} from '../resolve/kept-programs.ts';
import type { ResolvedPackage } from '../resolve/published-package.ts';
import type { ProgramSupply } from '../resolve/published-program.ts';
import type { LoadDocument } from '../resolve/resolve.ts';
import type { LoadedPackage } from './published-program.ts';

import {
  createCommandLink,
  deleteOwnCommandLink,
  findCommandPath,
  loadCommandPlaceState,
  moveOwnCommandLink,
} from '../lib/command-links.ts';
import { buildNote, buildStatus, parseAsideProse, parseProse } from '../output/blocks.ts';
import {
  buildCommandTakenError,
  buildRefusedProgramError,
  buildRequestedProgramsGoneError,
  formatRemoveCall,
  isCommandSupplied,
  listTakenCommands,
  planCommandLinks,
  selectRequestedPrograms,
} from '../resolve/kept-programs.ts';
import { formatResolvedPackage, isSameCombination } from '../resolve/published-package.ts';
import { findProgramSupply, listPublishedProgramNames } from '../resolve/published-program.ts';
import {
  bringPublishedPrograms,
  formatPackageCall,
  formatProofState,
  loadPublishedPackage,
} from './published-program.ts';

// A kept program as the results name it.
export type GlobalCommand = Pick<KeptCommand, 'name' | 'origin' | 'integrity'> & {
  path: string;
};

export const toGlobalCommand = (command: KeptCommand): GlobalCommand =>
{
  return { name: command.name, path: command.linkPath, origin: command.origin, integrity: command.integrity };
};

export const listCommandCells = (command: GlobalCommand): RichText[] =>
{
  return [command.name, formatProofState(command.origin), command.path];
};

export const buildCommandTable = (commands: GlobalCommand[]): Block =>
{
  return { kind: 'table', header: null, rows: commands.map(listCommandCells) };
};

// The lines on the commands a change took away.
export const listRemovedLines = (names: ProgramName[]): string[] =>
{
  return names.length === 0 ? [] : [`Removed ${names.join(', ')}`];
};

// One package that failed beside others that did not.
export const buildFailedPackageBlock = (title: string, error: BellError): Block =>
{
  return buildStatus({
    state: 'broken',
    title: title,
    lines: [parseProse(error.message)],
    body: [buildNote(parseAsideProse(error.fix))],
  });
};

export const nothingKeptBlock: Block = buildNote(
  parseProse('No programs are kept. `bell add -g <name>` keeps those of a package'),
);

export const formatUpdateCall = (registryUrl: string, name: PackageName): string =>
{
  return formatPackageCall({
    commandText: 'bell update -g',
    optionWords: [],
    registryUrl: registryUrl,
    name: name,
    version: null,
  });
};

export const getRecordName = (record: KeptPackageRecord): PackageName =>
{
  return record.kind === 'loaded' ? record.keptPackage.name : record.name;
};

// The records of the names in their order, or the error for the names nothing is kept of.
export const findKeptRecords = (params: {
  records: KeptPackageRecord[];
  names: PackageName[];
  usage: string;
}): BellResult<KeptPackageRecord[]> =>
{
  const found = params.names.flatMap((name) => params.records.filter((record) => getRecordName(record) === name));

  if (found.length === params.names.length)
  {
    return { success: true, value: found };
  }

  const keptNames = params.records.map(getRecordName);
  const absentNames = params.names.filter((name) => !keptNames.includes(name));
  const keptList = keptNames.length === 0 ? 'none' : formatPackageDisplayNames(keptNames);

  return {
    success: false,
    error: {
      code: 'not-found',
      message: `No program of ${formatPackageDisplayNames(absentNames)} is kept; the kept packages are: ${keptList}.`,
      fix: keptNames.length === 0
        ? 'Keep the programs of a package with `bell add -g <name>` first.'
        : `Run \`${params.usage}\` again with only names of kept packages: ${keptList}.`,
    },
  };
};

export const getCommandPlace = (
  context: CommandContext,
  command: Pick<KeptCommand, 'name' | 'linkPath'>,
): CommandPlace =>
{
  return { programs: context.programs, name: command.name, linkPath: command.linkPath };
};

export type DeletedCommandLinks = {
  // Also those whose link was gone already.
  removedCommands: ProgramName[];
  // Where something of others stands by now, which stays.
  leftPaths: string[];
};

export const deleteCommandLinks = async (
  context: CommandContext,
  commands: KeptCommand[],
): Promise<BellResult<DeletedCommandLinks>> =>
{
  const outcomes = await collectEachResult(commands, async (command) =>
  {
    const deleted = await deleteOwnCommandLink(getCommandPlace(context, command));

    return deleted.success
      ? { success: true, value: { command: command, isLeft: deleted.value === 'taken' } }
      : deleted;
  });

  return outcomes.success
    ? {
      success: true,
      value: {
        removedCommands: outcomes.value.filter(({ isLeft }) => !isLeft).map(({ command }) => command.name),
        leftPaths: outcomes.value.filter(({ isLeft }) => isLeft).map(({ command }) => command.linkPath),
      },
    }
    : outcomes;
};

// The version of the package to keep. A package stays with the registry it is kept from.
export const loadPackageToKeep = async (params: {
  context: CommandContext;
  loadDocument: LoadDocument;
  keptPackage: KeptPackage | null;
  name: PackageName;
  // null takes the newest one an install would take.
  version: Version | null;
  // What takes the package from the registry of this call once it is no longer kept, such as "the same command again".
  retryText: string;
}): Promise<BellResult<LoadedPackage>> =>
{
  const { context, keptPackage } = params;

  if (keptPackage !== null && keptPackage.registryUrl !== context.registryUrl)
  {
    const packageText = formatPackageDisplayName(params.name);

    // The option stands also for the default registry, since the environment may name another one.
    return {
      success: false,
      error: {
        code: 'command-taken',
        message:
          `The commands of ${packageText} are kept from the registry ${keptPackage.registryUrl}, and this call takes packages from ${context.registryUrl}.`,
        fix: `To take it from ${context.registryUrl}, run \`${
          formatRemoveCall(params.name)
        }\` first, then ${params.retryText}. To update it where it is, run \`bell update -g --registry ${keptPackage.registryUrl} ${packageText}\`.`,
      },
    };
  }

  return loadPublishedPackage({
    context: context,
    loadDocument: params.loadDocument,
    name: params.name,
    version: params.version,
  });
};

type PackageToKeep = {
  context: CommandContext;
  changes: KeptPackageChanges;
  // Of every package, this one included.
  records: KeptPackageRecord[];
  // null where nothing of the package is kept yet.
  keptPackage: KeptPackage | null;
  loaded: LoadedPackage;
  requestedPrograms: RequestedPrograms;
  // The version a call of `bell add -g` or `bell x` that an error suggests names; null names none.
  suggestedVersion: Version | null;
  // --yes. A version that is kept already needs no answer either.
  isConfirmed: boolean;
  commandText: 'bell add -g' | 'bell update -g';
  confirmedCallText: string;
};

const buildProgramCalls = (params: PackageToKeep): ProgramCalls =>
{
  const formatCall = (commandText: 'bell add -g' | 'bell x', name: ProgramName): string =>
  {
    return formatPackageCall({
      commandText: commandText,
      optionWords: ['--bin', name],
      registryUrl: params.context.registryUrl,
      name: params.loaded.resolved.name,
      version: params.suggestedVersion,
    });
  };

  return {
    formatKeepCall: (name) => formatCall('bell add -g', name),
    formatRunCall: (name) => formatCall('bell x', name),
  };
};

const loadCommandLook = async (params: PackageToKeep, name: ProgramName): Promise<BellResult<CommandLook>> =>
{
  const { context } = params;
  // RATTLEBELL_BIN_DIR may name another folder now than when the command was made.
  const held = params.keptPackage?.commands.find((command) => command.name === name);
  const linkPath = held?.linkPath ?? join(context.commandFolderPath, name);
  const placeState = await loadCommandPlaceState(getCommandPlace(context, { name: name, linkPath: linkPath }));

  if (!placeState.success)
  {
    return placeState;
  }

  const pathCommandPath = held === undefined
    ? await findCommandPath({
      name: name,
      pathVariable: context.env['PATH'] ?? '',
      currentFolderPath: context.cwd,
    })
    : null;

  return {
    success: true,
    value: { name: name, linkPath: linkPath, placeState: placeState.value, pathCommandPath: pathCommandPath },
  };
};

const loadCommandLooks = async (
  params: PackageToKeep,
  names: ProgramName[],
): Promise<BellResult<CommandLook[]>> =>
{
  const heldNames = (params.keptPackage?.commands ?? []).map((command) => command.name);
  const broken = params.records.find((record) => record.kind === 'broken');

  // Nobody can tell whether a broken record holds the new name.
  if (broken !== undefined && names.some((name) => !heldNames.includes(name)))
  {
    return { success: false, error: broken.error };
  }

  return collectEachResult(names, (name) => loadCommandLook(params, name));
};

const getCombination = (resolved: ResolvedPackage): DependencyCombination =>
{
  if (resolved.programSet === null)
  {
    throw new Error(`${formatResolvedPackage(resolved)} has programs without a program set.`);
  }

  return resolved.programSet.dependencies;
};

// The kept commands whose file is the one this machine would get now, and stands whole in the program store.
const loadCurrentCommands = async (
  params: PackageToKeep,
  supplies: ProgramSupply[],
): Promise<BellResult<ReadyCommand[]>> =>
{
  const { resolved } = params.loaded;
  const { keptPackage, context } = params;

  if (
    keptPackage === null
    || keptPackage.version !== resolved.version.version
    || !isSameCombination(keptPackage.dependencies, resolved.dependencies)
  )
  {
    return { success: true, value: [] };
  }

  const supplied = keptPackage.commands.filter((command) =>
  {
    return supplies.some((supply) => isCommandSupplied(command, supply));
  });
  const loaded = await collectEachResult(supplied, async (command) =>
  {
    const programPath = await context.programs.loadProgram(command);

    return programPath.success
      ? { success: true, value: { command: command, programPath: programPath.value } }
      : programPath;
  });

  return loaded.success
    ? {
      success: true,
      value: loaded.value.flatMap(({ command, programPath }) =>
      {
        return programPath === null ? [] : [{ command: command, programPath: programPath }];
      }),
    }
    : loaded;
};

const bringMissingCommands = async (
  params: PackageToKeep,
  looks: CommandLook[],
): Promise<BellResult<ReadyCommand[]>> =>
{
  if (looks.length === 0)
  {
    return { success: true, value: [] };
  }

  const programs = await bringPublishedPrograms({
    context: params.context,
    loaded: params.loaded,
    names: looks.map((look) => look.name),
    wantedTarget: null,
    isConfirmed: params.isConfirmed || params.keptPackage?.version === params.loaded.resolved.version.version,
    commandText: params.commandText,
    confirmedCallText: params.confirmedCallText,
  });

  if (!programs.success)
  {
    return programs;
  }

  return {
    success: true,
    value: looks.map((look) =>
    {
      const program = programs.value.find((candidate) => candidate.name === look.name);

      if (program === undefined)
      {
        throw new Error(`Nothing brought the program ${look.name} to this machine.`);
      }

      return {
        command: {
          name: program.name,
          integrity: program.integrity,
          origin: program.origin,
          linkPath: look.linkPath,
        },
        programPath: program.path,
      };
    }),
  };
};

// Creates the link where the place is free, also where an own link went since the look.
const placeCommandLink = async (
  context: CommandContext,
  ready: ReadyCommand,
  isOwnLink: boolean,
): Promise<BellResult<'placed' | 'taken'>> =>
{
  if (isOwnLink)
  {
    const moved = await moveOwnCommandLink(getCommandPlace(context, ready.command), ready.programPath);

    if (!moved.success)
    {
      return moved;
    }

    if (moved.value !== 'free')
    {
      return { success: true, value: moved.value === 'moved' ? 'placed' : 'taken' };
    }
  }

  const created = await createCommandLink({ linkPath: ready.command.linkPath, targetPath: ready.programPath });

  return created.success ? { success: true, value: created.value === 'created' ? 'placed' : 'taken' } : created;
};

type SettledPrograms = {
  supplies: ProgramSupply[];
  looks: CommandLook[];
  packageInError: PackageInError;
};

// Finds the programs to keep and the places of their commands, and refuses what this machine or the names do not allow.
const settlePrograms = async (params: PackageToKeep): Promise<BellResult<SettledPrograms>> =>
{
  const { keptPackage, loaded, requestedPrograms } = params;
  const { resolved } = loaded;
  const publishedNames = listPublishedProgramNames(resolved);

  if (!publishedNames.success)
  {
    return publishedNames;
  }

  const suppliesByName = new Map(publishedNames.value.map((name) =>
  {
    const supply = findProgramSupply({
      resolved: resolved,
      name: name,
      wantedTarget: null,
      machine: loaded.machine,
      sourceUrl: loaded.sourceUrl,
      commandText: params.commandText,
    });

    return [name, supply];
  }));
  const packageInError = {
    name: resolved.name,
    packageText: formatResolvedPackage(resolved),
    keptPackage: keptPackage,
    availableNames: publishedNames.value.filter((name) => suppliesByName.get(name)?.success === true),
    calls: buildProgramCalls(params),
  };
  const names = selectRequestedPrograms(requestedPrograms, publishedNames.value);

  if (requestedPrograms.kind === 'named' && names.length === 0)
  {
    return {
      success: false,
      error: buildRequestedProgramsGoneError({
        ...packageInError,
        requestedNames: requestedPrograms.names,
        publishedNames: publishedNames.value,
      }),
    };
  }

  const supplies = collectResults([...suppliesByName].flatMap(([name, supply]): BellResult<ProgramSupply>[] =>
  {
    if (!names.includes(name))
    {
      return [];
    }

    return supply.success
      ? [supply]
      : [{
        success: false,
        error: buildRefusedProgramError({
          ...packageInError,
          refusedName: name,
          requestedPrograms: requestedPrograms,
          error: supply.error,
        }),
      }];
  }));

  if (!supplies.success)
  {
    return supplies;
  }

  const looks = await loadCommandLooks(params, names);

  if (!looks.success)
  {
    return looks;
  }

  const takenCommands = listTakenCommands({
    keptPackage: keptPackage,
    otherPackages: params.records.flatMap((record) =>
    {
      return record.kind === 'loaded' && record.keptPackage.name !== resolved.name ? [record.keptPackage] : [];
    }),
    looks: looks.value,
  });

  if (takenCommands.length > 0)
  {
    return { success: false, error: buildCommandTakenError({ ...packageInError, takenCommands: takenCommands }) };
  }

  return {
    success: true,
    value: { supplies: supplies.value, looks: looks.value, packageInError: packageInError },
  };
};

// Answers the names of the commands it took away. A record names every own link at every moment of this order, so the
// next call finishes what a stop leaves open.
const saveCommands = async (params: {
  context: CommandContext;
  changes: KeptPackageChanges;
  newPackage: KeptPackage;
  plan: CommandLinkPlan;
  packageInError: PackageInError;
}): Promise<BellResult<ProgramName[]>> =>
{
  const { context, plan } = params;
  const deleted = await deleteCommandLinks(context, plan.linksToDelete);

  if (!deleted.success)
  {
    return deleted;
  }

  const saved = await params.changes.saveKeptPackage(params.newPackage);

  if (!saved.success)
  {
    return saved;
  }

  const placed = await collectEachResult([...plan.linksToCreate, ...plan.linksToMove], async (ready) =>
  {
    const outcome = await placeCommandLink(context, ready, plan.linksToMove.includes(ready));

    if (!outcome.success || outcome.value === 'placed')
    {
      return outcome;
    }

    return {
      success: false,
      error: buildCommandTakenError({
        ...params.packageInError,
        // The record names the command by now, so no other program helps.
        availableNames: [],
        takenCommands: [{ name: ready.command.name, holder: { kind: 'entry', path: ready.command.linkPath } }],
      }),
    };
  });

  if (!placed.success)
  {
    return placed;
  }

  for (const leftPath of deleted.value.leftPaths)
  {
    context.report({ kind: 'notice', text: `bell left ${leftPath} as it is, since it is no link of bell any more` });
  }

  return { success: true, value: deleted.value.removedCommands };
};

export type KeptPackageOutcome = {
  keptPackage: KeptPackage;
  isChanged: boolean;
  removedCommands: ProgramName[];
};

// Makes the commands of the package the ones that are asked for. Every refusal comes before the question to the
// person, and nothing changes before every program is on this machine.
export const keepPackagePrograms = async (params: PackageToKeep): Promise<BellResult<KeptPackageOutcome>> =>
{
  const settled = await settlePrograms(params);

  if (!settled.success)
  {
    return settled;
  }

  const { supplies, looks, packageInError } = settled.value;
  const currentCommands = await loadCurrentCommands(params, supplies);

  if (!currentCommands.success)
  {
    return currentCommands;
  }

  const currentNames = currentCommands.value.map((ready) => ready.command.name);
  const broughtCommands = await bringMissingCommands(
    params,
    looks.filter((look) => !currentNames.includes(look.name)),
  );

  if (!broughtCommands.success)
  {
    return broughtCommands;
  }

  const { context, keptPackage } = params;
  const { resolved } = params.loaded;
  const readyCommands = [...currentCommands.value, ...broughtCommands.value]
    .toSorted((left, right) => compareCodeUnits(left.command.name, right.command.name));
  const newPackage: KeptPackage = {
    registryUrl: context.registryUrl,
    name: resolved.name,
    version: resolved.version.version,
    dependencies: getCombination(resolved),
    requestedPrograms: params.requestedPrograms,
    commands: readyCommands.map((ready) => ready.command),
  };
  const plan = planCommandLinks({ keptPackage: keptPackage, readyCommands: readyCommands, looks: looks });

  if (
    broughtCommands.value.length === 0
    && isDeepStrictEqual(newPackage, keptPackage)
    && plan.linksToDelete.length + plan.linksToCreate.length + plan.linksToMove.length === 0
  )
  {
    return { success: true, value: { keptPackage: newPackage, isChanged: false, removedCommands: [] } };
  }

  const removedCommands = await saveCommands({
    context: context,
    changes: params.changes,
    newPackage: newPackage,
    plan: plan,
    packageInError: packageInError,
  });

  return removedCommands.success
    ? {
      success: true,
      value: { keptPackage: newPackage, isChanged: true, removedCommands: removedCommands.value },
    }
    : removedCommands;
};
