import { delimiter, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import type { DependencyCombination, ServedProgram } from '@rattlebell/contract/checks';
import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageName, ProgramName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';
import type { CandidateContext, YoungVersionRule } from '@rattlebell/resolver/version-refusals';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { collectEachResult, collectResults } from '@rattlebell/contract/errors';
import { formatPackageDisplayName } from '@rattlebell/contract/names';
import { buildCandidateContext } from '@rattlebell/resolver/version-refusals';

import type { CommandContext } from '../command.ts';
import type { CommandPlaceState } from '../lib/command-links.ts';
import type { KeptCommand, KeptPackage, KeptPackageChanges, RequestedPrograms } from '../lib/kept-programs.ts';
import type {
  CommandLinkPlan,
  CommandLook,
  CommandOwner,
  PackageInError,
  ProgramCalls,
  ReadyCommand,
} from '../resolve/kept-programs.ts';
import type { ResolvedPackage } from '../resolve/published-package.ts';
import type { FindOtherWay, ProgramSupply } from '../resolve/published-program.ts';
import type { LoadDocument } from '../resolve/resolve.ts';
import type { LoadedPackage, PreparedPrograms } from './published-program.ts';

import { refuseArguments } from '../command.ts';
import { findCommandPath, loadCommandPlaceState, placeCommandLink } from '../lib/command-links.ts';
import { formatPackageCall } from '../lib/package-arguments.ts';
import { findRegistryOption } from '../lib/registry.ts';
import {
  buildCommandTakenError,
  buildRefusedProgramError,
  buildRequestedProgramsGoneError,
  findCommandState,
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
import { findNativeProgramMachine, isMacCompilerHost } from '../toolchain/host.ts';
import { deleteCommandLinks, getCommandPlace } from './kept-command-links.ts';
import {
  bringPreparedPrograms,
  isVersionApproved,
  loadPublishedPackage,
  loadRunMachine,
  preparePublishedPrograms,
} from './published-program.ts';

// Global commands have no --target. They always bring a file for the machine that runs bell.
export const parseKeptCompilerPath = (
  command: 'add -g' | 'update -g' | 'outdated -g',
  context: CommandContext,
  option: string | null,
): BellResult<string | null> =>
{
  if (option === '')
  {
    return refuseArguments(command, '--compiler needs the path of a compiler folder.');
  }

  if (option !== null && !isMacCompilerHost(context.host))
  {
    return {
      success: false,
      error: {
        code: 'host-unsupported',
        message:
          `bell ${command} with --compiler needs a Mac with Apple silicon. This machine is ${context.host.platform}/${context.host.arch}.`,
        fix: 'Run bell with a Node.js for arm64 on a Mac with Apple silicon, or leave out --compiler.',
      },
    };
  }

  return { success: true, value: option === null ? null : resolve(context.cwd, option) };
};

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
  compilerFolderPath: string | null;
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
          formatKeptUpdateCall(params.keptPackage, params.compilerFolderPath)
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

// The record of a package as far as a plan reads those of others.
export type CommandOwnerRecord = {
  name: PackageName;
  // The error of a broken record.
  keptPackage: BellResult<CommandOwner>;
};

type PackageToPlan = {
  context: CommandContext;
  compilerFolderPath: string | null;
  // Of every package, this one included.
  records: CommandOwnerRecord[];
  // The links an earlier package of the same run would have taken away by now, where the run only plans.
  vacatedLinkPaths: string[];
  // null where nothing of the package is kept yet.
  keptPackage: KeptPackage | null;
  loaded: LoadedPackage;
  requestedPrograms: RequestedPrograms;
  // The version a call of `bell add -g` or `bell x` that an error suggests names; null names none.
  suggestedVersion: Version | null;
  // --yes. A program that is kept already at the version needs no answer either, while its file is the kept one.
  isConfirmed: boolean;
  commandText: 'bell add -g' | 'bell update -g';
};

type PackageToKeep = Omit<PackageToPlan, 'vacatedLinkPaths'> & {
  changes: KeptPackageChanges;
  confirmedCallText: string;
};

const buildProgramCalls = (params: PackageToPlan): ProgramCalls =>
{
  const formatCall = (commandText: 'bell add -g' | 'bell x', name: ProgramName): string =>
  {
    return formatPackageCall({
      context: params.context,
      commandText: commandText,
      // A call of bell x knows nothing of what is kept, and one of bell add -g may stand behind a bell remove -g.
      options: {
        'allow-young': params.loaded.resolved.youngVersions.length > 0,
        'bin': name,
        'compiler': commandText === 'bell add -g' ? params.compilerFolderPath : null,
      },
      name: params.loaded.resolved.name,
      version: params.suggestedVersion,
    });
  };

  return {
    formatKeepCall: (name) => formatCall('bell add -g', name),
    formatRunCall: (name) => formatCall('bell x', name),
  };
};

const findOtherCommandPath = async (params: PackageToPlan, name: ProgramName): Promise<string | null> =>
{
  const entries = (params.context.env['PATH'] ?? '').split(delimiter).filter((entry) =>
  {
    return !params.vacatedLinkPaths.includes(resolve(params.context.cwd, entry, name));
  });

  return entries.length === 0
    ? null
    : findCommandPath({ name: name, pathVariable: entries.join(delimiter), currentFolderPath: params.context.cwd });
};

const loadCommandLook = async (params: PackageToPlan, name: ProgramName): Promise<BellResult<CommandLook>> =>
{
  // RATTLEBELL_BIN_DIR may name another folder now than when the command was made.
  const held = params.keptPackage?.commands.find((command) => command.name === name);
  const linkPath = held?.path ?? join(params.context.commandFolderPath, name);
  const placeState: BellResult<CommandPlaceState> = params.vacatedLinkPaths.includes(linkPath)
    ? { success: true, value: { kind: 'free' } }
    : await loadCommandPlaceState(getCommandPlace(params.context, { name: name, path: linkPath }));

  if (!placeState.success)
  {
    return placeState;
  }

  const pathCommandPath = held === undefined ? await findOtherCommandPath(params, name) : null;

  return {
    success: true,
    value: { name: name, linkPath: linkPath, placeState: placeState.value, pathCommandPath: pathCommandPath },
  };
};

const loadCommandLooks = async (
  params: PackageToPlan,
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

// Whether the package is kept from the program set this machine would get now.
const isSameProgramSet = (params: PackageToPlan): boolean =>
{
  return params.keptPackage !== null
    && params.keptPackage.version === params.loaded.resolved.version.version
    && isSameCombination(params.keptPackage.dependencies, params.loaded.resolved.dependencies);
};

// The kept commands whose file is the one this machine would get now, and stands whole in the program store.
const loadCurrentCommands = async (
  params: PackageToPlan,
  supplies: ProgramSupply[],
): Promise<BellResult<ReadyCommand[]>> =>
{
  if (params.keptPackage === null || !isSameProgramSet(params))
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

const isVersionKept = (params: PackageToPlan): boolean =>
{
  return params.keptPackage?.version === params.loaded.resolved.version.version;
};

// Whether the kept package holds the very file this machine would get now. A build has no listed file, so it counts
// while it takes the sources of the kept combination.
const isSupplyKept = (params: PackageToPlan, supply: ProgramSupply): boolean =>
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
const isEveryProgramKept = (params: PackageToPlan, names: ProgramName[], supplies: ProgramSupply[]): boolean =>
{
  return names.every((name) =>
  {
    return supplies.some((supply) => getSupplyName(supply) === name && isSupplyKept(params, supply));
  });
};

type SettledPrograms = {
  supplies: ProgramSupply[];
  looks: CommandLook[];
  packageInError: PackageInError;
  findOtherWay: FindOtherWay;
};

// Finds the programs to keep and the places of their commands, and refuses what this machine or the names do not allow.
const settlePrograms = async (params: PackageToPlan): Promise<BellResult<SettledPrograms>> =>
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

const buildNewPackage = (params: PackageToPlan, readyCommands: ReadyCommand[]): KeptPackage =>
{
  return {
    registryUrl: params.context.registryUrl,
    name: params.loaded.resolved.name,
    version: params.loaded.resolved.version.version,
    dependencies: getCombination(params.loaded.resolved),
    requestedPrograms: params.requestedPrograms,
    commands: readyCommands.map((ready) => ready.command)
      .toSorted((left, right) => compareCodeUnits(left.name, right.name)),
  };
};

export type PackagePlan = {
  settled: SettledPrograms;
  // The commands whose files this machine holds already.
  currentCommands: ReadyCommand[];
  // The places of the others, whose programs are still to be brought.
  looksToBring: CommandLook[];
  prepared: PreparedPrograms | null;
  // Whether a person has to allow code of the version first.
  needsConfirmation: boolean;
  // Whether to apply the plan changes anything: a file, a link, or the record.
  isChanged: boolean;
};

// Decides what to do for the commands of the package to be the ones that are asked for, and refuses whatever can be
// refused before a question. It reads alone: no lock, no file, no link, no record, and no question.
export const planPackagePrograms = async (params: PackageToPlan): Promise<BellResult<PackagePlan>> =>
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
  const looksToBring = settled.value.looks.filter((look) => !currentNames.includes(look.name));
  const namesToBring = looksToBring.map((look) => look.name);
  const prepared = await preparePublishedPrograms({
    context: params.context,
    loaded: params.loaded,
    names: namesToBring,
    findOtherWay: settled.value.findOtherWay,
    wantedTarget: null,
    compilerFolderPath: params.compilerFolderPath,
    commandText: params.commandText,
  });

  if (!prepared.success)
  {
    return prepared;
  }

  const isAnswered = namesToBring.length === 0
    || params.isConfirmed
    || isEveryProgramKept(params, namesToBring, settled.value.supplies)
    || await isVersionApproved(params.context, params.loaded, prepared.value);
  const links = planCommandLinks({
    keptPackage: params.keptPackage,
    readyCommands: currentCommands.value,
    looks: settled.value.looks,
  });

  return {
    success: true,
    value: {
      settled: settled.value,
      currentCommands: currentCommands.value,
      looksToBring: looksToBring,
      prepared: prepared.value,
      needsConfirmation: !isAnswered,
      isChanged: looksToBring.length > 0
        || !isDeepStrictEqual(buildNewPackage(params, currentCommands.value), params.keptPackage)
        || links.linksToDelete.length + links.linksToPlace.length > 0,
    },
  };
};

// added: a command the package did not hold. updated: another file than before. restored: the file of the record, which
// was gone from the program store or whose link did not lead to it. unchanged: the command stays as it stands.
export type CommandChange = 'added' | 'updated' | 'restored' | 'unchanged';

export type PlannedCommand = Omit<KeptCommand, 'integrity'> & {
  // null for a program this machine has yet to build, whose file nobody knows before.
  integrity: KeptCommand['integrity'] | null;
  change: CommandChange;
};

// Part of the answer alone. Neither a record nor a portable export can choose a compiler for a later call.
export type LocalBuild = { compilerFolderPath?: string; };

const describeLocalBuild = (plan: PackagePlan): LocalBuild =>
{
  const toolchain = plan.prepared?.build?.toolchain;

  return toolchain !== undefined && 'folderPath' in toolchain ? { compilerFolderPath: toolchain.folderPath } : {};
};

export type ForeseenPackage = {
  localBuild: LocalBuild;
  // Every command the package would hold, sorted by name.
  commands: PlannedCommand[];
  removedCommands: ProgramName[];
  // Where something of others stands in the place of a command, which would stay.
  leftPaths: string[];
  // The links that would go.
  vacatedLinkPaths: string[];
};

const isLinkedTo = (look: CommandLook, programPath: string): boolean =>
{
  return findCommandState(look.placeState, { kind: 'whole', path: programPath }) === 'linked';
};

const foreseeProvedCommand = async (
  params: PackageToPlan,
  look: CommandLook,
  program: ServedProgram,
): Promise<BellResult<PlannedCommand>> =>
{
  // Also refuses a changed file in the store, which stops the update as well.
  const storedPath = await params.context.programs.loadProgram(program);

  if (!storedPath.success)
  {
    return storedPath;
  }

  const held = params.keptPackage?.commands.find((command) => command.name === look.name);
  const isSameFile = held?.origin === 'proved' && held.integrity === program.integrity;
  const sameFileChange = storedPath.value !== null && isLinkedTo(look, storedPath.value) ? 'unchanged' : 'restored';
  const heldChange = isSameFile ? sameFileChange : 'updated';

  return {
    success: true,
    value: {
      name: look.name,
      path: look.linkPath,
      origin: 'proved',
      integrity: program.integrity,
      change: held === undefined ? 'added' : heldChange,
    },
  };
};

const foreseeBuiltCommand = (params: PackageToPlan, look: CommandLook): PlannedCommand =>
{
  const held = params.keptPackage?.commands.find((command) => command.name === look.name);
  const heldChange = held?.origin === 'built' && isSameProgramSet(params) ? 'restored' : 'updated';

  return {
    name: look.name,
    path: look.linkPath,
    origin: 'built',
    integrity: null,
    change: held === undefined ? 'added' : heldChange,
  };
};

const foreseeCommand = async (
  params: PackageToPlan,
  plan: PackagePlan,
  look: CommandLook,
): Promise<BellResult<PlannedCommand>> =>
{
  const current = plan.currentCommands.find((ready) => ready.command.name === look.name);

  if (current !== undefined)
  {
    const change = isLinkedTo(look, current.programPath) ? 'unchanged' : 'restored';

    return { success: true, value: { ...current.command, change: change } };
  }

  const served = (plan.prepared?.supplies ?? []).flatMap((supply) => supply.kind === 'proved' ? [supply.program] : [])
    .find((program) => program.name === look.name);

  return served === undefined
    ? { success: true, value: foreseeBuiltCommand(params, look) }
    : foreseeProvedCommand(params, look, served);
};

// Says what the plan would leave behind, without a change. It cannot foresee a download or a build that fails, nor the
// answer of a person.
export const foreseePackagePrograms = async (
  params: PackageToPlan,
  plan: PackagePlan,
): Promise<BellResult<ForeseenPackage>> =>
{
  const commands = await collectEachResult(plan.settled.looks, (look) => foreseeCommand(params, plan, look));

  if (!commands.success)
  {
    return commands;
  }

  const lostCommands = (params.keptPackage?.commands ?? []).filter((command) =>
  {
    return !plan.settled.looks.some((look) => look.name === command.name);
  });
  const places = await collectEachResult(lostCommands, async (command) =>
  {
    const state = await loadCommandPlaceState(getCommandPlace(params.context, command));

    return state.success ? { success: true, value: { command: command, kind: state.value.kind } } : state;
  });

  return places.success
    ? {
      success: true,
      value: {
        localBuild: describeLocalBuild(plan),
        commands: commands.value.toSorted((left, right) => compareCodeUnits(left.name, right.name)),
        removedCommands: places.value.filter(({ kind }) => kind !== 'taken').map(({ command }) => command.name),
        leftPaths: places.value.filter(({ kind }) => kind === 'taken').map(({ command }) => command.path),
        vacatedLinkPaths: places.value.filter(({ kind }) => kind === 'own-link').map(({ command }) => command.path),
      },
    }
    : places;
};

const bringMissingCommands = async (
  params: PackageToKeep,
  plan: PackagePlan,
): Promise<BellResult<ReadyCommand[]>> =>
{
  if (plan.looksToBring.length === 0)
  {
    return { success: true, value: [] };
  }

  const programs = await bringPreparedPrograms({
    context: params.context,
    loaded: params.loaded,
    prepared: plan.prepared,
    findOtherWay: plan.settled.findOtherWay,
    isVersionKept: params.keptPackage?.version === params.loaded.resolved.version.version
      && plan.looksToBring.some((look) => isCommandHeld(params.keptPackage, look.name)),
    isConfirmed: !plan.needsConfirmation,
    commandText: params.commandText,
    confirmedCallText: params.confirmedCallText,
  });

  if (!programs.success)
  {
    return programs;
  }

  return {
    success: true,
    value: plan.looksToBring.map((look) =>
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
  localBuild: LocalBuild;
  keptPackage: KeptPackage;
  isChanged: boolean;
  removedCommands: ProgramName[];
};

// Makes the commands of the package the ones that are asked for. Every refusal comes before the question to the
// person, and nothing changes before every program is on this machine.
export const keepPackagePrograms = async (params: PackageToKeep): Promise<BellResult<KeptPackageOutcome>> =>
{
  const packageToPlan = { ...params, vacatedLinkPaths: [] };
  const planned = await planPackagePrograms(packageToPlan);

  if (!planned.success)
  {
    return planned;
  }

  const plan = planned.value;
  const broughtCommands = await bringMissingCommands(params, plan);

  if (!broughtCommands.success)
  {
    return broughtCommands;
  }

  const readyCommands = [...plan.currentCommands, ...broughtCommands.value]
    .toSorted((left, right) => compareCodeUnits(left.command.name, right.command.name));
  const newPackage = buildNewPackage(packageToPlan, readyCommands);

  if (!plan.isChanged)
  {
    return { success: true, value: { keptPackage: newPackage, localBuild: {}, isChanged: false, removedCommands: [] } };
  }

  const removedCommands = await saveCommands({
    context: params.context,
    changes: params.changes,
    newPackage: newPackage,
    plan: planCommandLinks({
      keptPackage: params.keptPackage,
      readyCommands: readyCommands,
      looks: plan.settled.looks,
    }),
    packageInError: plan.settled.packageInError,
  });

  return removedCommands.success
    ? {
      success: true,
      value: {
        keptPackage: newPackage,
        localBuild: describeLocalBuild(plan),
        isChanged: true,
        removedCommands: removedCommands.value,
      },
    }
    : removedCommands;
};
