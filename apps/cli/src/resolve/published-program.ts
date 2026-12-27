import type { ListedProgram, ServedProgram } from '@rattlebell/contract/checks';
import type { CompilerTarget } from '@rattlebell/contract/compilers';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { ProgramName } from '@rattlebell/contract/names';
import type { Integrity } from '@rattlebell/contract/versions';

import { compilerTargetTexts } from '@rattlebell/contract/compilers';
import { formatPackageDisplayName, formatPackageVersionDisplayName } from '@rattlebell/contract/names';
import { UPDATE_FIX } from '@rattlebell/contract/site';

import type { ResolvedPackage } from './published-package.ts';

import { toOneLine } from './foreign-text.ts';
import { buildOpenChoiceTexts, chooseProgram } from './program-choice.ts';

type ProgramMachineRuns = {
  kind: 'runs';
  target: CompilerTarget;
};

type ProgramMachineRunsNone = {
  kind: 'runs-none';
  // A clause without its full stop, such as "this machine is x86-64 Linux without AVX2".
  reason: string;
};

// Which published programs the machine of bell runs.
export type ProgramMachine = ProgramMachineRuns | ProgramMachineRunsNone;

const BUILT_TARGET = 'aarch64-darwin' satisfies CompilerTarget;

type ProgramSupplyProved = {
  kind: 'proved';
  program: ServedProgram;
};

type ProgramSupplyBuilt = {
  kind: 'built';
  name: ProgramName;
  target: typeof BUILT_TARGET;
};

// Where this machine gets a program from: the file the proof ended with, or a build from the source.
export type ProgramSupply = ProgramSupplyProved | ProgramSupplyBuilt;

// A program in the store of this machine, checked.
export type ReadyProgram = {
  name: ProgramName;
  path: string;
  integrity: Integrity;
  origin: ProgramSupply['kind'];
};

type WithheldProgram = Extract<ListedProgram, { state: 'withheld'; }>;

const formatPackage = (resolved: ResolvedPackage): string =>
{
  return formatPackageVersionDisplayName(resolved.name, resolved.version.version);
};

const buildNoProgramError = (resolved: ResolvedPackage): BellError =>
{
  const packageText = formatPackageDisplayName(resolved.name);

  // The parse of the document leaves out a program whose target or state this bell does not know.
  if (resolved.programSet !== null)
  {
    return {
      code: 'program-not-found',
      message: `The registry lists no program of ${formatPackage(resolved)} that this bell knows.`,
      fix: UPDATE_FIX,
    };
  }

  return {
    code: 'program-not-found',
    message: `The registry lists no program of ${
      formatPackage(resolved)
    }: it is a library, or it was proved before the registry kept programs.`,
    fix:
      `Use a library in a project, with \`bell add ${packageText}\`. For a program, name another version, or try later: a new version, or a new check of this one, can bring it. \`bell info ${packageText}\` lists the versions.`,
  };
};

// Each name once, the withheld programs too; never empty.
export const listPublishedProgramNames = (resolved: ResolvedPackage): BellResult<ProgramName[]> =>
{
  const names = new Set(resolved.programSet?.programs.map((program) => program.name));

  return names.size === 0
    ? { success: false, error: buildNoProgramError(resolved) }
    : { success: true, value: [...names] };
};

export const choosePublishedProgram = (params: {
  resolved: ResolvedPackage;
  // Of listPublishedProgramNames.
  programNames: ProgramName[];
  // As a person typed it; null where nobody named one.
  wantedName: string | null;
  // The command that takes the program, such as `bell x`.
  commandText: string;
}): BellResult<ProgramName> =>
{
  const choice = chooseProgram({
    packageName: params.resolved.name,
    programNames: params.programNames,
    wantedName: params.wantedName,
  });

  switch (choice.kind)
  {
    case 'chosen':
      return { success: true, value: choice.name };
    case 'no-program':
      return { success: false, error: buildNoProgramError(params.resolved) };
    case 'unknown-name':
    case 'several':
    {
      const texts = buildOpenChoiceTexts({
        choice: choice,
        packageText: formatPackage(params.resolved),
        formatCall: (programName) =>
        {
          return `${params.commandText} --bin ${programName} ${formatPackageDisplayName(params.resolved.name)}`;
        },
      });

      return {
        success: false,
        error: { code: choice.kind === 'several' ? 'invalid-request' : 'program-not-found', ...texts },
      };
    }
  }
};

const formatBuildFix = (sourceUrl: string): string =>
{
  return `Build the program from its source at ${sourceUrl} to run it on this machine.`;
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
  sourceUrl: string;
}): BellError =>
{
  return {
    code: 'program-not-found',
    message: `${params.packageText} has no program ${params.name} for ${
      compilerTargetTexts[params.machineTarget]
    }, which this machine is. It has one for ${params.targets.join(', ')}.`,
    fix: formatBuildFix(params.sourceUrl),
  };
};

const buildOtherTargetError = (params: {
  programText: string;
  wantedTarget: CompilerTarget;
  machineTarget: CompilerTarget;
  sourceUrl: string;
}): BellError =>
{
  return {
    code: 'host-unsupported',
    message: `The target ${params.wantedTarget} of ${params.programText} runs on ${
      compilerTargetTexts[params.wantedTarget]
    } alone, and this machine is ${compilerTargetTexts[params.machineTarget]}.`,
    fix: `Leave out --target to take the program for this machine. Its source is at ${params.sourceUrl} to read.`,
  };
};

const buildWithheldError = (params: {
  programText: string;
  cause: WithheldProgram['cause'];
  sourceUrl: string;
}): BellError =>
{
  switch (params.cause?.kind)
  {
    case 'license-not-open':
      return {
        code: 'program-not-found',
        message: `The registry does not pass on ${params.programText}, because the license of ${
          formatPackageVersionDisplayName(params.cause.name, params.cause.version)
        }, "${toOneLine(params.cause.license)}", is not an open one.`,
        fix: formatBuildFix(params.sourceUrl),
      };
    case 'license-text-missing':
      return {
        code: 'program-not-found',
        message: `The registry does not pass on ${params.programText}, because ${
          formatPackageVersionDisplayName(params.cause.name, params.cause.version)
        } carries no text of its license.`,
        fix: formatBuildFix(params.sourceUrl),
      };
    case 'blocked':
      return {
        code: 'program-not-found',
        message: `The registry took back ${params.programText} ("${toOneLine(params.cause.message)}").`,
        fix: `Do not run the program before you know why. Its source is at ${params.sourceUrl} to read.`,
      };
    case 'file-missing':
      return {
        code: 'program-not-found',
        message: `The registry holds no file of ${params.programText}, for example because it was too large to keep.`,
        fix: formatBuildFix(params.sourceUrl),
      };
    case undefined:
      return {
        code: 'program-not-found',
        message: `The registry does not pass on ${params.programText} for a reason this bell does not know.`,
        fix: `${UPDATE_FIX} The source of the program is at ${params.sourceUrl} to read.`,
      };
  }
};

const findSupplyForMachine = (params: {
  // Of every target.
  entries: ListedProgram[];
  name: ProgramName;
  machineTarget: CompilerTarget;
  programText: string;
  sourceUrl: string;
}): BellResult<ProgramSupply> =>
{
  const refuseWithheld = (cause: WithheldProgram['cause']): BellResult<ProgramSupply> =>
  {
    return {
      success: false,
      error: buildWithheldError({ programText: params.programText, cause: cause, sourceUrl: params.sourceUrl }),
    };
  };
  const withheld = params.entries.filter((entry) => entry.state === 'withheld');
  const blocked = withheld.find((entry) => entry.cause?.kind === 'blocked');

  // A block speaks of the program and not of the file for one target.
  if (blocked !== undefined)
  {
    return refuseWithheld(blocked.cause);
  }

  const own = params.entries.find((entry) => entry.target === params.machineTarget);

  if (own?.state === 'served')
  {
    return { success: true, value: { kind: 'proved', program: own } };
  }

  if (params.machineTarget !== BUILT_TARGET)
  {
    return refuseWithheld(own?.cause ?? null);
  }

  // Every known cause but a block is about passing a file on, which a build from the source does not do. An unknown one
  // may be a block of a newer registry.
  return withheld.some((entry) => entry.cause === null)
    ? refuseWithheld(null)
    : { success: true, value: { kind: 'built', name: params.name, target: BUILT_TARGET } };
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
}): BellResult<ProgramSupply> =>
{
  const packageText = formatPackage(params.resolved);
  const programText = `the program ${params.name} of ${packageText}`;
  const entries = (params.resolved.programSet?.programs ?? []).filter((program) => program.name === params.name);

  if (entries.length === 0)
  {
    throw new Error(`The program set of ${packageText} holds no program ${params.name}.`);
  }

  const builtTargets: CompilerTarget[] = params.machine.kind === 'runs' && params.machine.target === BUILT_TARGET
    ? [BUILT_TARGET]
    : [];
  const targets = [...new Set([...entries.map((entry) => entry.target), ...builtTargets])];
  const wantedTarget = targets.find((target) => target === params.wantedTarget) ?? null;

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

  if (params.machine.kind === 'runs-none')
  {
    return {
      success: false,
      error: {
        code: 'host-unsupported',
        message: `${params.commandText} cannot run ${programText} here: ${params.machine.reason}.`,
        fix: formatBuildFix(params.sourceUrl),
      },
    };
  }

  if (!targets.includes(params.machine.target))
  {
    return {
      success: false,
      error: buildMachineTargetMissingError({
        packageText: packageText,
        name: params.name,
        machineTarget: params.machine.target,
        targets: targets,
        sourceUrl: params.sourceUrl,
      }),
    };
  }

  if (wantedTarget !== null && wantedTarget !== params.machine.target)
  {
    return {
      success: false,
      error: buildOtherTargetError({
        programText: programText,
        wantedTarget: wantedTarget,
        machineTarget: params.machine.target,
        sourceUrl: params.sourceUrl,
      }),
    };
  }

  return findSupplyForMachine({
    entries: entries,
    name: params.name,
    machineTarget: params.machine.target,
    programText: programText,
    sourceUrl: params.sourceUrl,
  });
};
