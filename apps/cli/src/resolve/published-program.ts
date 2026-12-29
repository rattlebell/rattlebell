import type { ListedProgram, ServedProgram } from '@rattlebell/contract/checks';
import type { CompilerTarget } from '@rattlebell/contract/compilers';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { ProgramName } from '@rattlebell/contract/names';
import type { Integrity } from '@rattlebell/contract/versions';

import { compilerTargetTexts, PROVING_COMPILER_TARGET } from '@rattlebell/contract/compilers';
import { quoteForeignText } from '@rattlebell/contract/foreign-text';
import { formatPackageDisplayName, formatPackageVersionDisplayName } from '@rattlebell/contract/names';
import { UPDATE_FIX } from '@rattlebell/contract/site';

import type { ProgramNamesToChooseFrom } from './program-choice.ts';
import type { ResolvedPackage } from './published-package.ts';

import { formatAddCommand } from '../lib/dependency-lists.ts';
import { chooseProgram } from './program-choice.ts';
import { formatResolvedPackage } from './published-package.ts';

type ProgramMachineRuns = {
  kind: 'runs';
  // The first is the one a call without --target takes.
  targets: [CompilerTarget, ...CompilerTarget[]];
};

type ProgramMachineBuildsOnly = {
  kind: 'builds-only';
  // Why it runs no published program, a clause without its full stop, such as "this machine is Linux on arm64".
  reason: string;
};

type ProgramMachineNeither = {
  kind: 'neither';
  // A clause as the one of ProgramMachineBuildsOnly.
  reason: string;
  // The whole fix for a program with a served file, which names machines that run it.
  runElsewhereFix: string;
};

// What the machine of bell does with a published program: it runs the file of a target and can build one from the source,
// it can only build one, or neither.
export type ProgramMachine = ProgramMachineRuns | ProgramMachineBuildsOnly | ProgramMachineNeither;

const BUILT_TARGET = 'aarch64-darwin' satisfies CompilerTarget;

type ProgramSupplyProved = {
  kind: 'proved';
  program: ServedProgram;
};

type ProgramSupplyBuilt = {
  kind: 'built';
  name: ProgramName;
};

// Where this machine gets a program from: the file the proof ended with, or a build from the source.
export type ProgramSupply = ProgramSupplyProved | ProgramSupplyBuilt;

export const getSupplyTarget = (supply: ProgramSupply): CompilerTarget =>
{
  switch (supply.kind)
  {
    case 'proved':
      return supply.program.target;
    case 'built':
      return BUILT_TARGET;
  }
};

// How `bell x` still runs a program on this machine where another call, or the same one for another target, cannot.
type OtherWay = {
  kind: ProgramSupply['kind'];
  // A sentence that starts with the call.
  text: string;
};

// The names are those of the call, and the way is one for each of them; its text names the first. The target is the one
// that failed, null where none was tried. Null where no way is left.
export type FindOtherWay = (names: ProgramName[], failedTarget: CompilerTarget | null) => OtherWay | null;

// A program in the store of this machine, checked.
export type ReadyProgram = {
  name: ProgramName;
  path: string;
  integrity: Integrity;
  target: CompilerTarget;
  origin: ProgramSupply['kind'];
};

type WithheldProgram = Extract<ListedProgram, { state: 'withheld'; }>;

const buildNoProgramError = (resolved: ResolvedPackage, registry: string | null): BellError =>
{
  // The parse of the document leaves out a program whose target or state this bell does not know.
  if (resolved.programSet !== null)
  {
    return {
      code: 'program-not-found',
      message: `The registry lists no program of ${formatResolvedPackage(resolved)} that this bell knows.`,
      fix: UPDATE_FIX,
    };
  }

  const addCommand = formatAddCommand({
    options: { 'allow-young': resolved.youngVersions.length > 0 },
    registry: registry,
    packages: [{ name: resolved.name, range: null }],
    list: 'dependencies',
  });

  return {
    code: 'program-not-found',
    message: `The registry lists no program of ${
      formatResolvedPackage(resolved)
    }: it is a library, or it was proved before the registry kept programs.`,
    fix:
      `Use a library in a project, with \`${addCommand}\`. For a program, name another version, or try later: a new version, or a new check of this one, can bring it. \`bell info ${
        formatPackageDisplayName(resolved.name)
      }\` lists the versions.`,
  };
};

// Each name once, the withheld programs too.
export const listPublishedProgramNames = (params: {
  resolved: ResolvedPackage;
  // The value of --registry a suggested bell add needs, null for none.
  registry: string | null;
}): BellResult<ProgramNamesToChooseFrom> =>
{
  const names = new Set(params.resolved.programSet?.programs.map((program) => program.name));
  const [firstName, ...otherNames] = names;

  return firstName === undefined
    ? { success: false, error: buildNoProgramError(params.resolved, params.registry) }
    : { success: true, value: [firstName, ...otherNames] };
};

const hasServedFileForTarget = (params: {
  resolved: ResolvedPackage;
  names: ProgramName[];
  target: CompilerTarget;
}): boolean =>
{
  const servedNames = (params.resolved.programSet?.programs ?? [])
    .filter((program) => program.state === 'served' && program.target === params.target)
    .map((program) => program.name);

  return params.names.every((name) => servedNames.includes(name));
};

const listProgramEntries = (resolved: ResolvedPackage, name: ProgramName): ListedProgram[] =>
{
  return (resolved.programSet?.programs ?? []).filter((program) => program.name === name);
};

export const choosePublishedProgram = (params: {
  resolved: ResolvedPackage;
  // As a person typed it; null where nobody named one.
  wantedName: string | null;
  // The call of the command that names the program, at the version its caller named.
  formatCall: (programName: ProgramName) => string;
  // As chooseProgram takes it.
  keptArgumentsClause: string;
  // The value of --registry a suggested bell add needs, null for none.
  registry: string | null;
}): BellResult<ProgramName> =>
{
  const programNames = listPublishedProgramNames(params);

  if (!programNames.success)
  {
    return programNames;
  }

  return chooseProgram({
    packageName: params.resolved.name,
    programNames: programNames.value,
    wantedName: params.wantedName,
    packageText: formatResolvedPackage(params.resolved),
    formatCall: params.formatCall,
    keptArgumentsClause: params.keptArgumentsClause,
    unknownNameCode: 'program-not-found',
  });
};

const formatOwnBuildFix = (machineKind: ProgramMachine['kind'], sourceUrl: string): string =>
{
  switch (machineKind)
  {
    case 'runs':
    case 'builds-only':
      return `Build the program from its source at ${sourceUrl} to run it on this machine.`;
    case 'neither':
      return `Build the program from its source at ${sourceUrl} on a machine that runs the Rattle compiler: macOS, Linux, or Windows on x86-64, where a processor of x86-64 needs AVX2.`;
  }
};

// The other way of `bell x` before the one without bell.
const formatBuildFix = (params: {
  machineKind: ProgramMachine['kind'];
  sourceUrl: string;
  otherWay: OtherWay | null;
}): string =>
{
  const ownBuildFix = formatOwnBuildFix(params.machineKind, params.sourceUrl);

  switch (params.otherWay?.kind)
  {
    case undefined:
      return ownBuildFix;
    case 'proved':
      return `${params.otherWay.text} ${ownBuildFix}`;
    case 'built':
      return `${params.otherWay.text} The source is at ${params.sourceUrl} to read.`;
  }
};

const buildTargetMissingError = (params: {
  packageText: string;
  name: ProgramName;
  wantedTarget: string;
  targets: CompilerTarget[];
}): BellError =>
{
  return {
    code: 'program-not-found',
    message:
      `${params.packageText} has no program ${params.name} for the target "${params.wantedTarget}". It has one for ${
        params.targets.join(', ')
      }.`,
    fix: 'Name one of these targets, or leave out --target to take the one of this machine.',
  };
};

const buildMachineTargetMissingError = (params: {
  packageText: string;
  name: ProgramName;
  machineTarget: CompilerTarget;
  targets: CompilerTarget[];
  commandText: string;
  buildFix: string;
}): BellError =>
{
  return {
    code: 'program-not-found',
    message: `${params.packageText} has no program ${params.name} for ${
      compilerTargetTexts[params.machineTarget]
    }, the target ${params.commandText} takes on this machine. It has one for ${params.targets.join(', ')}.`,
    fix: params.buildFix,
  };
};

const buildOtherTargetError = (params: {
  programText: string;
  wantedTarget: CompilerTarget;
  machineTarget: CompilerTarget;
  commandText: string;
  sourceUrl: string;
}): BellError =>
{
  return {
    code: 'host-unsupported',
    message: `The target ${params.wantedTarget} of ${params.programText} runs on ${
      compilerTargetTexts[params.wantedTarget]
    } alone, and on this machine ${params.commandText} takes the one for ${compilerTargetTexts[params.machineTarget]}.`,
    fix: `Leave out --target to take the program for this machine. Its source is at ${params.sourceUrl} to read.`,
  };
};

const buildWithheldError = (params: {
  programText: string;
  cause: WithheldProgram['cause'];
  buildFix: string;
  sourceUrl: string;
  otherWay: OtherWay | null;
}): BellError =>
{
  switch (params.cause?.kind)
  {
    case 'license-not-open':
      return {
        code: 'program-not-found',
        message: `The registry does not pass on ${params.programText}, because the license of ${
          formatPackageVersionDisplayName(params.cause.name, params.cause.version)
        }, ${quoteForeignText(params.cause.license)}, is not an open one.`,
        fix: params.buildFix,
      };
    case 'license-text-missing':
      return {
        code: 'program-not-found',
        message: `The registry does not pass on ${params.programText}, because ${
          formatPackageVersionDisplayName(params.cause.name, params.cause.version)
        } carries no text of its license.`,
        fix: params.buildFix,
      };
    case 'blocked':
      return {
        code: 'program-not-found',
        message: `The registry took back ${params.programText} (${quoteForeignText(params.cause.message)}).`,
        fix: `Do not run the program before you know why. Its source is at ${params.sourceUrl} to read.`,
      };
    case 'file-missing':
      return {
        code: 'program-not-found',
        message: `The registry holds no file of ${params.programText}, for example because it was too large to keep.`,
        fix: params.buildFix,
      };
    case undefined:
      return {
        code: 'program-not-found',
        message: `The registry does not pass on ${params.programText} for a reason this bell does not know.`,
        fix: [
          ...(params.otherWay === null ? [] : [params.otherWay.text]),
          UPDATE_FIX,
          `The source of the program is at ${params.sourceUrl} to read.`,
        ].join(' '),
      };
  }
};

const listWithheldPrograms = (entries: ListedProgram[]): WithheldProgram[] =>
{
  return entries.filter((entry) => entry.state === 'withheld');
};

// The targets bell can name to a person: those whose file is served, and the one this machine builds for.
export const listAvailableTargets = (entries: ListedProgram[], machineTargets: CompilerTarget[]): CompilerTarget[] =>
{
  const withheld = listWithheldPrograms(entries);

  // A block speaks of the program and not of the file for one target.
  if (withheld.some((entry) => entry.cause?.kind === 'blocked'))
  {
    return [];
  }

  const servedTargets = entries.filter((entry) => entry.state === 'served').map((entry) => entry.target);
  // Every known cause but a block is about passing a file on, which a build from the source does not do. An unknown one
  // may be a block of a newer registry.
  const isBuiltHere = machineTargets.includes(BUILT_TARGET) && withheld.every((entry) => entry.cause !== null);
  const builtTargets: CompilerTarget[] = isBuiltHere ? [BUILT_TARGET] : [];

  return [...new Set([...servedTargets, ...builtTargets])];
};

// The machine is the one of `bell x`, which runs more than a link starts.
export const createOtherWaySearch = (params: {
  resolved: ResolvedPackage;
  machine: ProgramMachine;
  // The call of `bell x` for the program; null for the target it takes without --target.
  formatRunCall: (name: ProgramName, target: CompilerTarget | null) => string;
}): FindOtherWay =>
{
  return (names, failedTarget) =>
  {
    const machineTargets = params.machine.kind === 'runs' ? params.machine.targets : [];
    const target = machineTargets.find((candidate) =>
    {
      return candidate !== failedTarget && names.every((name) =>
      {
        return listAvailableTargets(listProgramEntries(params.resolved, name), machineTargets).includes(candidate);
      });
    });
    const [firstName] = names;

    if (target === undefined || firstName === undefined)
    {
      return null;
    }

    const callText = `\`${params.formatRunCall(firstName, target === machineTargets[0] ? null : target)}\``;

    if (!hasServedFileForTarget({ resolved: params.resolved, names: names, target: target }))
    {
      return {
        kind: 'built',
        text: `${callText} builds ${firstName} from its source on this machine, and no proof covers what it builds.`,
      };
    }

    // A machine that runs programs for x86-64 Linux itself has no other target to fail for.
    const placeText = target === PROVING_COMPILER_TARGET ? ' in Docker' : '';

    return { kind: 'proved', text: `${callText} runs the proved file of ${firstName}${placeText}.` };
  };
};

// Why a program without an available target has none: what speaks of the whole program first, then what a person asked
// for, by its target or by the machine.
const findDecidingCause = (params: {
  entries: ListedProgram[];
  wantedTarget: string | null;
  machineTargets: CompilerTarget[];
}): WithheldProgram['cause'] =>
{
  const withheld = listWithheldPrograms(params.entries);
  const blocked = withheld.find((entry) => entry.cause?.kind === 'blocked');

  if (blocked !== undefined)
  {
    return blocked.cause;
  }

  // An unknown cause alone keeps such a machine from a build.
  if (params.machineTargets.includes(BUILT_TARGET))
  {
    return null;
  }

  const asked = withheld.find((entry) => entry.target === params.wantedTarget)
    ?? withheld.find((entry) => params.machineTargets.includes(entry.target))
    ?? withheld[0];

  return asked?.cause ?? null;
};

// Refuses whatever can be refused before a file is downloaded.
export const findProgramSupply = (params: {
  resolved: ResolvedPackage;
  // One of the program set.
  name: ProgramName;
  // As a person typed it; null takes the one of the machine.
  wantedTarget: string | null;
  machine: ProgramMachine;
  // Where a person reads the source of the package.
  sourceUrl: string;
  // The command that takes the program, such as `bell x`.
  commandText: string;
  findOtherWay: FindOtherWay;
}): BellResult<ProgramSupply> =>
{
  const packageText = formatResolvedPackage(params.resolved);
  const programText = `the program ${params.name} of ${packageText}`;
  const entries = listProgramEntries(params.resolved, params.name);

  if (entries.length === 0)
  {
    throw new Error(`The program set of ${packageText} holds no program ${params.name}.`);
  }

  const formatFixAfter = (otherWay: OtherWay | null): string =>
  {
    return formatBuildFix({ machineKind: params.machine.kind, sourceUrl: params.sourceUrl, otherWay: otherWay });
  };
  const refuseWithheld = (
    cause: WithheldProgram['cause'],
    failedTarget: CompilerTarget | null,
  ): BellResult<ProgramSupply> =>
  {
    const otherWay = params.findOtherWay([params.name], failedTarget);

    return {
      success: false,
      error: buildWithheldError({
        programText: programText,
        cause: cause,
        buildFix: formatFixAfter(otherWay),
        sourceUrl: params.sourceUrl,
        otherWay: otherWay,
      }),
    };
  };
  const machineTargets = params.machine.kind === 'runs' ? params.machine.targets : [];
  const targets = listAvailableTargets(entries, machineTargets);

  // No target and no other machine helps then, so the cause comes before both.
  if (targets.length === 0)
  {
    return refuseWithheld(
      findDecidingCause({ entries: entries, wantedTarget: params.wantedTarget, machineTargets: machineTargets }),
      null,
    );
  }

  // A target whose file is withheld is known too: its refusal below says more than that there is none.
  const wantedTarget = [...targets, ...entries.map((entry) => entry.target)]
    .find((target) => target === params.wantedTarget) ?? null;

  if (params.wantedTarget !== null && wantedTarget === null)
  {
    return {
      success: false,
      error: buildTargetMissingError({
        packageText: packageText,
        name: params.name,
        wantedTarget: params.wantedTarget,
        targets: targets,
      }),
    };
  }

  if (params.machine.kind !== 'runs')
  {
    return {
      success: false,
      error: {
        code: 'host-unsupported',
        message: `${params.commandText} cannot run ${programText} here: ${params.machine.reason}.`,
        fix: params.machine.kind === 'neither'
          ? params.machine.runElsewhereFix
          : formatFixAfter(params.findOtherWay([params.name], null)),
      },
    };
  }

  const [firstTarget] = params.machine.targets;
  const isWantedHere = wantedTarget !== null && params.machine.targets.includes(wantedTarget);
  const ownTarget = isWantedHere ? wantedTarget : firstTarget;
  const own = entries.find((entry) => entry.target === ownTarget);

  if (own === undefined && !targets.includes(ownTarget))
  {
    return {
      success: false,
      error: buildMachineTargetMissingError({
        packageText: packageText,
        name: params.name,
        machineTarget: ownTarget,
        targets: targets,
        commandText: params.commandText,
        buildFix: formatFixAfter(params.findOtherWay([params.name], ownTarget)),
      }),
    };
  }

  if (wantedTarget !== null && wantedTarget !== ownTarget)
  {
    return {
      success: false,
      error: buildOtherTargetError({
        programText: programText,
        wantedTarget: wantedTarget,
        machineTarget: ownTarget,
        commandText: params.commandText,
        sourceUrl: params.sourceUrl,
      }),
    };
  }

  if (own?.state === 'served')
  {
    return { success: true, value: { kind: 'proved', program: own } };
  }

  // An available target without a file is the one this machine builds for.
  return targets.includes(ownTarget)
    ? { success: true, value: { kind: 'built', name: params.name } }
    : refuseWithheld(own?.cause ?? null, ownTarget);
};
