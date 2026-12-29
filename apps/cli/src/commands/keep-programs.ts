import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import type { DependencyCombination } from '@rattlebell/contract/checks';
import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageName, ProgramName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';
import type { CandidateContext, YoungVersionRule } from '@rattlebell/resolver/version-refusals';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { collectEachResult, collectResults } from '@rattlebell/contract/errors';
import { formatPackageDisplayName } from '@rattlebell/contract/names';
import { buildCandidateContext } from '@rattlebell/resolver/version-refusals';

import type { CommandContext } from '../command.ts';
import type { KeptPackage, KeptPackageChanges, KeptPackageRecord, RequestedPrograms } from '../lib/kept-programs.ts';
import type {
  CommandLinkPlan,
  CommandLook,
  PackageInError,
  ProgramCalls,
  ReadyCommand,
} from '../resolve/kept-programs.ts';
import type { ResolvedPackage } from '../resolve/published-package.ts';
import type { FindOtherWay, ProgramSupply } from '../resolve/published-program.ts';
import type { LoadDocument } from '../resolve/resolve.ts';
import type { LoadedPackage } from './published-program.ts';

import { findCommandPath, loadCommandPlaceState, placeCommandLink } from '../lib/command-links.ts';
import { formatPackageCall } from '../lib/package-arguments.ts';
import { findRegistryOption } from '../lib/registry.ts';
import {
  buildCommandTakenError,
  buildRefusedProgramError,
  buildRequestedProgramsGoneError,
  formatKeptUpdateCall,
  formatRemoveCall,
  isCommandHeld,
  isCommandSupplied,
  listTakenCommands,
  planCommandLinks,
  selectRequestedPrograms,
} from '../resolve/kept-programs.ts';
import { formatResolvedPackage, isSameCombination } from '../resolve/published-package.ts';
import { createOtherWaySearch, findProgramSupply, listPublishedProgramNames } from '../resolve/published-program.ts';
import { findNativeProgramMachine } from '../toolchain/host.ts';
import { deleteCommandLinks, getCommandPlace } from './kept-command-links.ts';
import { bringPublishedPrograms, loadPublishedPackage, loadRunMachine } from './published-program.ts';

// The kept versions count as old enough, so no age moves a package back that a person took young, and no other young
// version comes in with it.
export const buildKeptPackageContext = (params: {
  context: CommandContext;
  // null for a package that is not kept yet.
  keptPackage: KeptPackage | null;
  young: YoungVersionRule;
}): CandidateContext =>
{
  return buildCandidateContext({
    now: params.context.now(),
    young: params.young,
    ageMetVersions: params.keptPackage === null
      ? {}
      : { ...params.keptPackage.dependencies, [params.keptPackage.name]: params.keptPackage.version },
  });
};

// The version of the package to keep. A package stays with the registry it is kept from.
export const loadPackageToKeep = async (params: {
  context: CommandContext;
  loadDocument: LoadDocument;
  keptPackage: KeptPackage | null;
  young: YoungVersionRule;
  name: PackageName;
  // null takes the newest one an install would take.
  version: Version | null;
  // The sentence that names the way to another version; null where a call without a version takes the newest one.
  otherVersionFix: string | null;
  // What takes the package from the registry of this call once it is no longer kept, such as "the same command again".
  retryText: string;
}): Promise<BellResult<LoadedPackage>> =>
{
  if (params.keptPackage !== null && params.keptPackage.registryUrl !== params.context.registryUrl)
  {
    return {
      success: false,
      error: {
        code: 'registry-mismatch',
        message: `The commands of ${
          formatPackageDisplayName(params.name)
        } are kept from the registry ${params.keptPackage.registryUrl}, and this call takes packages from ${params.context.registryUrl}.`,
        fix: `To take it from ${params.context.registryUrl}, run \`${
          formatRemoveCall(params.name)
        }\` first, then ${params.retryText}. To update it where it is, run \`${
          formatKeptUpdateCall(params.keptPackage)
        }\`.`,
      },
    };
  }

  return loadPublishedPackage({
    context: params.context,
    // A link starts its program without bell, so without Docker.
    machine: findNativeProgramMachine(params.context.host, await params.context.host.loadCpuInfoText()),
    candidateContext: buildKeptPackageContext(params),
    loadDocument: params.loadDocument,
    name: params.name,
    version: params.version,
    otherVersionFix: params.otherVersionFix,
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
  // --yes. A program that is kept already at the version needs no answer either, while its file is the kept one.
  isConfirmed: boolean;
  commandText: 'bell add -g' | 'bell update -g';
  confirmedCallText: string;
};

const buildProgramCalls = (params: PackageToKeep): ProgramCalls =>
{
  const formatCall = (commandText: 'bell add -g' | 'bell x', name: ProgramName): string =>
  {
    return formatPackageCall({
      context: params.context,
      commandText: commandText,
      // A call of bell x knows nothing of what is kept, and one of bell add -g may stand behind a bell remove -g.
      options: { 'allow-young': params.loaded.resolved.youngVersions.length > 0, 'bin': name },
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
  // RATTLEBELL_BIN_DIR may name another folder now than when the command was made.
  const held = params.keptPackage?.commands.find((command) => command.name === name);
  const linkPath = held?.path ?? join(params.context.commandFolderPath, name);
  const placeState = await loadCommandPlaceState(getCommandPlace(params.context, { name: name, path: linkPath }));

  if (!placeState.success)
  {
    return placeState;
  }

  const pathCommandPath = held === undefined
    ? await findCommandPath({
      name: name,
      pathVariable: params.context.env['PATH'] ?? '',
      currentFolderPath: params.context.cwd,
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
  const keptPackages = collectResults(params.records.map((record) => record.keptPackage));

  // Nobody can tell whether a broken record holds a new name. `bell add -g` has stopped for any broken record before;
  // `bell update -g` stops here, and goes on where the package holds every name already.
  if (!keptPackages.success && names.some((name) => !isCommandHeld(params.keptPackage, name)))
  {
    return keptPackages;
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
  if (
    params.keptPackage === null
    || params.keptPackage.version !== params.loaded.resolved.version.version
    || !isSameCombination(params.keptPackage.dependencies, params.loaded.resolved.dependencies)
  )
  {
    return { success: true, value: [] };
  }

  const supplied = params.keptPackage.commands.filter((command) =>
  {
    return supplies.some((supply) => isCommandSupplied(command, supply));
  });
  const loaded = await collectEachResult(supplied, async (command) =>
  {
    const programPath = await params.context.programs.loadProgram(command);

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

const isVersionKept = (params: PackageToKeep): boolean =>
{
  return params.keptPackage?.version === params.loaded.resolved.version.version;
};

// Whether the kept package holds the very file this machine would get now. A build has no listed file, so it counts
// while it takes the sources of the kept combination.
const isSupplyKept = (params: PackageToKeep, supply: ProgramSupply): boolean =>
{
  const { keptPackage } = params;

  return keptPackage !== null
    && isVersionKept(params)
    && keptPackage.commands.some((command) => isCommandSupplied(command, supply))
    && (supply.kind === 'proved' || isSameCombination(keptPackage.dependencies, params.loaded.resolved.dependencies));
};

const getSupplyName = (supply: ProgramSupply): ProgramName =>
{
  return supply.kind === 'proved' ? supply.program.name : supply.name;
};

// Whether the question for the programs had its answer, whoever gave it: each of them is kept at this version, with the
// file it has now. Another file of the same version, as a new combination brings it, had none.
const isEveryProgramKept = (params: PackageToKeep, names: ProgramName[], supplies: ProgramSupply[]): boolean =>
{
  return names.every((name) =>
  {
    return supplies.some((supply) => getSupplyName(supply) === name && isSupplyKept(params, supply));
  });
};

const bringMissingCommands = async (params: {
  toKeep: PackageToKeep;
  // Of the commands that are missing.
  looks: CommandLook[];
  // Of every program to keep.
  supplies: ProgramSupply[];
  findOtherWay: FindOtherWay;
}): Promise<BellResult<ReadyCommand[]>> =>
{
  const names = params.looks.map((look) => look.name);
  const programs = await bringPublishedPrograms({
    context: params.toKeep.context,
    loaded: params.toKeep.loaded,
    names: names,
    wantedTarget: null,
    isConfirmed: params.toKeep.isConfirmed || isEveryProgramKept(params.toKeep, names, params.supplies),
    isVersionKept: isVersionKept(params.toKeep) && names.some((name) => isCommandHeld(params.toKeep.keptPackage, name)),
    commandText: params.toKeep.commandText,
    confirmedCallText: params.toKeep.confirmedCallText,
    findOtherWay: params.findOtherWay,
  });

  if (!programs.success)
  {
    return programs;
  }

  return {
    success: true,
    value: params.looks.map((look) =>
    {
      const program = programs.value.find((candidate) => candidate.name === look.name);

      if (program === undefined)
      {
        throw new Error(`Nothing brought the program ${look.name} to this machine.`);
      }

      return {
        command: {
          name: program.name,
          path: look.linkPath,
          origin: program.origin,
          integrity: program.integrity,
        },
        programPath: program.path,
      };
    }),
  };
};

type SettledPrograms = {
  supplies: ProgramSupply[];
  looks: CommandLook[];
  packageInError: PackageInError;
  findOtherWay: FindOtherWay;
};

// Finds the programs to keep and the places of their commands, and refuses what this machine or the names do not allow.
const settlePrograms = async (params: PackageToKeep): Promise<BellResult<SettledPrograms>> =>
{
  const calls = buildProgramCalls(params);
  const findOtherWay = createOtherWaySearch({
    resolved: params.loaded.resolved,
    machine: await loadRunMachine(params.context),
    formatRunCall: calls.formatRunCall,
  });
  const publishedNames = listPublishedProgramNames({
    resolved: params.loaded.resolved,
    registry: findRegistryOption(params.context),
  });

  if (!publishedNames.success)
  {
    return publishedNames;
  }

  const suppliesByName = new Map(publishedNames.value.map((name) =>
  {
    const supply = findProgramSupply({
      resolved: params.loaded.resolved,
      name: name,
      wantedTarget: null,
      machine: params.loaded.machine,
      sourceUrl: params.loaded.sourceUrl,
      commandText: params.commandText,
      findOtherWay: findOtherWay,
    });

    return [name, supply];
  }));
  const packageInError: PackageInError = {
    name: params.loaded.resolved.name,
    packageText: formatResolvedPackage(params.loaded.resolved),
    keptPackage: params.keptPackage,
    requestedPrograms: params.requestedPrograms,
    availableNames: publishedNames.value.filter((name) => suppliesByName.get(name)?.success === true),
    calls: calls,
  };
  const names = selectRequestedPrograms(params.requestedPrograms, publishedNames.value);

  if (params.requestedPrograms.kind === 'named' && names.length === 0)
  {
    return {
      success: false,
      error: buildRequestedProgramsGoneError({
        ...packageInError,
        requestedNames: params.requestedPrograms.names,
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
        error: buildRefusedProgramError({ ...packageInError, refusedName: name, error: supply.error }),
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
    keptPackage: params.keptPackage,
    otherPackages: params.records.flatMap((record) =>
    {
      return record.keptPackage.success && record.name !== params.loaded.resolved.name
        ? [record.keptPackage.value]
        : [];
    }),
    looks: looks.value,
  });

  if (takenCommands.length > 0)
  {
    return { success: false, error: buildCommandTakenError({ ...packageInError, takenCommands: takenCommands }) };
  }

  return {
    success: true,
    value: {
      supplies: supplies.value,
      looks: looks.value,
      packageInError: packageInError,
      findOtherWay: findOtherWay,
    },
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
  const deleted = await deleteCommandLinks(params.context, params.plan.linksToDelete);

  if (!deleted.success)
  {
    return deleted;
  }

  const saved = await params.changes.saveKeptPackage(params.newPackage);

  if (!saved.success)
  {
    return saved;
  }

  const placed = await collectEachResult(params.plan.linksToPlace, async (ready) =>
  {
    const outcome = await placeCommandLink(getCommandPlace(params.context, ready.command), ready.programPath);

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
        takenCommands: [{ name: ready.command.name, holder: { kind: 'entry', path: ready.command.path } }],
      }),
    };
  });

  if (!placed.success)
  {
    return placed;
  }

  for (const leftPath of deleted.value.leftPaths)
  {
    params.context.report({
      kind: 'notice',
      text: `bell left ${leftPath} as it is, since it is no link of bell any more`,
    });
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

  const currentCommands = await loadCurrentCommands(params, settled.value.supplies);

  if (!currentCommands.success)
  {
    return currentCommands;
  }

  const currentNames = currentCommands.value.map((ready) => ready.command.name);
  const broughtCommands = await bringMissingCommands({
    toKeep: params,
    looks: settled.value.looks.filter((look) => !currentNames.includes(look.name)),
    supplies: settled.value.supplies,
    findOtherWay: settled.value.findOtherWay,
  });

  if (!broughtCommands.success)
  {
    return broughtCommands;
  }

  const readyCommands = [...currentCommands.value, ...broughtCommands.value]
    .toSorted((left, right) => compareCodeUnits(left.command.name, right.command.name));
  const newPackage: KeptPackage = {
    registryUrl: params.context.registryUrl,
    name: params.loaded.resolved.name,
    version: params.loaded.resolved.version.version,
    dependencies: getCombination(params.loaded.resolved),
    requestedPrograms: params.requestedPrograms,
    commands: readyCommands.map((ready) => ready.command),
  };
  const plan = planCommandLinks({
    keptPackage: params.keptPackage,
    readyCommands: readyCommands,
    looks: settled.value.looks,
  });

  if (
    broughtCommands.value.length === 0
    && isDeepStrictEqual(newPackage, params.keptPackage)
    && plan.linksToDelete.length + plan.linksToPlace.length === 0
  )
  {
    return { success: true, value: { keptPackage: newPackage, isChanged: false, removedCommands: [] } };
  }

  const removedCommands = await saveCommands({
    context: params.context,
    changes: params.changes,
    newPackage: newPackage,
    plan: plan,
    packageInError: settled.value.packageInError,
  });

  return removedCommands.success
    ? {
      success: true,
      value: { keptPackage: newPackage, isChanged: true, removedCommands: removedCommands.value },
    }
    : removedCommands;
};
