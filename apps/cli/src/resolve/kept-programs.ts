import type { BellError } from '@rattlebell/contract/errors';
import type { PackageName, ProgramName } from '@rattlebell/contract/names';

import { formatPackageDisplayName } from '@rattlebell/contract/names';

import type { CommandPlaceState } from '../lib/command-links.ts';
import type { KeptCommand, KeptPackage, RequestedPrograms } from '../lib/kept-programs.ts';
import type { ProgramNamesToChooseFrom } from './program-choice.ts';
import type { ProgramSupply } from './published-program.ts';

import { bellProgramNames } from '../lib/program-name.ts';

// linked: the link leads to the file of the record. outdated: an own link that leads to another file, left by a call
// that was stopped. missing: nothing stands there, or the file it leads to is gone. replaced: something of others
// stands there.
export type CommandState = 'linked' | 'outdated' | 'missing' | 'replaced';

export const findCommandState = (
  placeState: CommandPlaceState,
  // Of the file of the record in the program store; null once the store lost it.
  programPath: string | null,
): CommandState =>
{
  switch (placeState.kind)
  {
    case 'free':
      return 'missing';
    case 'taken':
      return 'replaced';
    case 'own-link':
      if (programPath === null)
      {
        return 'missing';
      }

      return placeState.targetPath === programPath ? 'linked' : 'outdated';
  }
};

// The programs of the set the package is kept with. Empty where the version has none of the named ones.
export const selectRequestedPrograms = (
  requestedPrograms: RequestedPrograms,
  publishedNames: ProgramNamesToChooseFrom,
): ProgramName[] =>
{
  switch (requestedPrograms.kind)
  {
    case 'every':
      return publishedNames;
    case 'named':
      return publishedNames.filter((name) => requestedPrograms.names.includes(name));
  }
};

// Whether the kept file is the one this machine would get now. A build has no hash to compare it with.
export const isCommandSupplied = (command: KeptCommand, supply: ProgramSupply): boolean =>
{
  switch (supply.kind)
  {
    case 'proved':
      return command.name === supply.program.name && command.integrity === supply.program.integrity
        && command.origin === 'proved';
    case 'built':
      return command.name === supply.name && command.origin === 'built';
  }
};

// What stands where a command of the package goes.
export type CommandLook = {
  name: ProgramName;
  linkPath: string;
  placeState: CommandPlaceState;
  // The command the PATH finds under a name the package does not hold yet; null for a name it holds.
  pathCommandPath: string | null;
};

type CommandHolderBell = {
  kind: 'bell';
};

type CommandHolderKeptPackage = {
  kind: 'kept-package';
  name: PackageName;
};

type CommandHolderEntry = {
  kind: 'entry';
  path: string;
};

type CommandHolderPathCommand = {
  kind: 'path-command';
  path: string;
};

type CommandHolder =
  | CommandHolderBell
  | CommandHolderKeptPackage
  | CommandHolderEntry
  | CommandHolderPathCommand;

export type TakenCommand = {
  name: ProgramName;
  holder: CommandHolder;
};

type CommandsToKeep = {
  // null for a package that is not kept yet.
  keptPackage: KeptPackage | null;
  // Every other package with a record.
  otherPackages: KeptPackage[];
  looks: CommandLook[];
};

const isCommandHeld = (keptPackage: KeptPackage | null, name: ProgramName): boolean =>
{
  return keptPackage !== null && keptPackage.commands.some((command) => command.name === name);
};

const findCommandHolder = (params: CommandsToKeep, look: CommandLook): CommandHolder | null =>
{
  if (isCommandHeld(params.keptPackage, look.name))
  {
    return look.placeState.kind === 'taken' ? { kind: 'entry', path: look.linkPath } : null;
  }

  if (bellProgramNames.includes(look.name))
  {
    return { kind: 'bell' };
  }

  const holdingPackage = params.otherPackages.find((other) => isCommandHeld(other, look.name));

  if (holdingPackage !== undefined)
  {
    return { kind: 'kept-package', name: holdingPackage.name };
  }

  // Also a link of bell, since no record says whose it is.
  if (look.placeState.kind !== 'free')
  {
    return { kind: 'entry', path: look.linkPath };
  }

  return look.pathCommandPath === null ? null : { kind: 'path-command', path: look.pathCommandPath };
};

export const listTakenCommands = (params: CommandsToKeep): TakenCommand[] =>
{
  return params.looks.flatMap((look) =>
  {
    const holder = findCommandHolder(params, look);

    return holder === null ? [] : [{ name: look.name, holder: holder }];
  });
};

// A command as the record will name it, with its file in the program store.
export type ReadyCommand = {
  command: KeptCommand;
  programPath: string;
};

export type CommandLinkPlan = {
  // Of the commands the new record leaves out.
  linksToDelete: KeptCommand[];
  linksToCreate: ReadyCommand[];
  linksToMove: ReadyCommand[];
};

// The links that change; one that leads to its file already stands in no list. No name may be taken.
export const planCommandLinks = (params: {
  keptPackage: KeptPackage | null;
  readyCommands: ReadyCommand[];
  looks: CommandLook[];
}): CommandLinkPlan =>
{
  const readyNames = params.readyCommands.map((ready) => ready.command.name);
  const listReadyIn = (state: CommandState): ReadyCommand[] =>
  {
    return params.readyCommands.filter((ready) =>
    {
      const look = params.looks.find((candidate) => candidate.name === ready.command.name);

      if (look === undefined)
      {
        throw new Error(`Nobody looked at the place of the command ${ready.command.name}.`);
      }

      return findCommandState(look.placeState, ready.programPath) === state;
    });
  };

  return {
    linksToDelete: (params.keptPackage?.commands ?? []).filter((command) => !readyNames.includes(command.name)),
    linksToCreate: listReadyIn('missing'),
    linksToMove: listReadyIn('outdated'),
  };
};

// The calls an error suggests, each on the package it speaks of.
export type ProgramCalls = {
  // `bell add -g` with --bin.
  formatKeepCall: (name: ProgramName) => string;
  // `bell x` with --bin.
  formatRunCall: (name: ProgramName) => string;
};

export type PackageInError = {
  name: PackageName;
  // With its version, such as "@acme/http 1.2.0".
  packageText: string;
  keptPackage: KeptPackage | null;
  // The programs of the version this machine gets.
  availableNames: ProgramName[];
  calls: ProgramCalls;
};

export const formatRemoveCall = (name: PackageName): string =>
{
  return `bell remove -g ${formatPackageDisplayName(name)}`;
};

// How to keep other programs of the package than those that failed; no sentence where it has none.
const listOtherProgramSentences = (params: PackageInError, failedNames: ProgramName[]): string[] =>
{
  const isEveryKept = params.keptPackage?.requestedPrograms.kind === 'every';
  const otherNames = params.availableNames.filter((name) =>
  {
    return !failedNames.includes(name) && (isEveryKept || !isCommandHeld(params.keptPackage, name));
  });
  const [exampleName] = otherNames;

  if (exampleName === undefined)
  {
    return [];
  }

  const namesText = otherNames.join(' or ');
  const keepCall = params.calls.formatKeepCall(exampleName);

  // A package kept with every program stays so, whatever --bin names.
  return isEveryKept
    ? [`Or keep ${namesText} alone: run \`${formatRemoveCall(params.name)}\`, then \`${keepCall}\`.`]
    : [`Or keep ${namesText} with --bin, as in \`${keepCall}\`.`];
};

const formatHolder = (holder: CommandHolder): string =>
{
  switch (holder.kind)
  {
    case 'bell':
      return 'a name of bell itself';
    case 'kept-package':
      return `a command of the kept package ${formatPackageDisplayName(holder.name)}`;
    case 'entry':
      return `something else stands at ${holder.path}`;
    case 'path-command':
      return `the PATH finds ${holder.path}`;
  }
};

const listHolderSentences = (params: PackageInError, takenCommands: TakenCommand[]): string[] =>
{
  const bellNames = takenCommands.flatMap(({ name, holder }) => holder.kind === 'bell' ? [name] : []);
  const holdingNames = takenCommands.flatMap(({ holder }) => holder.kind === 'kept-package' ? [holder.name] : []);
  const isOtherCommandStanding = takenCommands.some(({ holder }) =>
  {
    return holder.kind === 'entry' || holder.kind === 'path-command';
  });

  return [
    ...(isOtherCommandStanding ? ['Remove or rename the other command, then run the same command again.'] : []),
    ...[...new Set(holdingNames)].map((name) =>
    {
      return `\`${formatRemoveCall(name)}\` takes the commands of ${formatPackageDisplayName(name)} away.`;
    }),
    ...bellNames.map((name) => `\`${params.calls.formatRunCall(name)}\` runs ${name} without a command of its own.`),
  ];
};

export const buildCommandTakenError = (params: PackageInError & { takenCommands: TakenCommand[]; }): BellError =>
{
  const takenTexts = params.takenCommands.map(({ name, holder }) => `${name} (${formatHolder(holder)})`);
  const takenNames = params.takenCommands.map((taken) => taken.name);

  return {
    code: 'command-taken',
    message: `${params.packageText} needs command names that are taken: ${
      takenTexts.join(', ')
    }. bell replaces no command of others.`,
    fix: [
      ...listHolderSentences(params, params.takenCommands),
      ...listOtherProgramSentences(params, takenNames),
    ].join(' '),
  };
};

// The refusal of one program, which stops the whole package.
export const buildRefusedProgramError = (
  params: PackageInError & { refusedName: ProgramName; requestedPrograms: RequestedPrograms; error: BellError; },
): BellError =>
{
  const heldSentences = isCommandHeld(params.keptPackage, params.refusedName)
    ? [`The command ${params.refusedName} stays as it is until \`${formatRemoveCall(params.name)}\`.`]
    : [];
  const otherSentences = params.requestedPrograms.kind === 'every'
    ? listOtherProgramSentences(params, [params.refusedName])
    : [];

  return {
    code: params.error.code,
    message: params.error.message,
    fix: [params.error.fix, ...heldSentences, ...otherSentences].join(' '),
  };
};

// For a version that dropped every program the package is kept with.
export const buildRequestedProgramsGoneError = (
  params: PackageInError & { requestedNames: ProgramName[]; publishedNames: ProgramNamesToChooseFrom; },
): BellError =>
{
  return {
    code: 'program-not-found',
    message: `${params.packageText} has none of the programs the package is kept with (${
      params.requestedNames.join(', ')
    }). It has ${params.publishedNames.join(', ')}.`,
    fix: `Keep one of them, such as with \`${params.calls.formatKeepCall(params.publishedNames[0])}\`, or run \`${
      formatRemoveCall(params.name)
    }\`. Until then the commands stay as they are.`,
  };
};
