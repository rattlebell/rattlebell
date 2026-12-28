import type { BellError } from '@rattlebell/contract/errors';
import type { PackageName, ProgramName, ScriptName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';
import type { PackagePrograms } from '@rattlebell/proof-system/proof-system';

import type { BuildVariant } from './build-command.ts';

import { PROVING_COMPILER_TARGET } from '@rattlebell/contract/compilers';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { formatPackageDisplayName, formatPackageVersionDisplayName } from '@rattlebell/contract/names';

import { findClosestName } from '../lib/closest-name.ts';
import { buildNamedRunCommand } from './build-command.ts';

// What a fix that suggests another form of the same call keeps of it. An argument may be a secret, such as a password,
// so no error shows one, and each fix says instead that the arguments stay.
export type RunCallRest = {
  variant: BuildVariant;
  // The value of --registry; null for a call that needs none.
  registry: string | null;
  hasProgramArguments: boolean;
};

// Follows the calls a fix suggests; empty for a call without arguments.
export const formatKeptArgumentsClause = (
  call: Pick<RunCallRest, 'hasProgramArguments'>,
  suggestedCallCount: number,
): string =>
{
  if (!call.hasProgramArguments)
  {
    return '';
  }

  return suggestedCallCount === 1 ? ', with the same arguments' : ', each with the same arguments';
};

// A direct dependency and the programs a project that depends on it can start.
export type DependencyPrograms = {
  name: PackageName;
  // As installed.
  version: Version;
  // Neither a program nor a fault where the root is a program, since no build takes such a package as a dependency.
  programs: PackagePrograms;
};

// A script takes no option that says how a program is built.
const scriptVariant: BuildVariant = { mode: 'development', target: PROVING_COMPILER_TARGET };

const formatNamedCall = (call: RunCallRest, name: string): string =>
{
  return buildNamedRunCommand({ variant: call.variant, options: { registry: call.registry }, words: [name] }).text;
};

const formatOwnProgramCall = (call: RunCallRest, programText: string, endWords: string[]): string =>
{
  return buildNamedRunCommand({
    variant: call.variant,
    options: { registry: call.registry, bin: programText },
    words: endWords,
  }).text;
};

const formatPackageProgramCall = (params: {
  call: RunCallRest;
  packageText: string;
  programText: string;
}): string =>
{
  return buildNamedRunCommand({
    variant: params.call.variant,
    options: { registry: params.call.registry, package: params.packageText },
    words: [params.programText],
  }).text;
};

export const formatDependencyCall = (params: {
  call: RunCallRest;
  packageName: PackageName;
  programName: ProgramName;
}): string =>
{
  return formatPackageProgramCall({
    call: params.call,
    packageText: formatPackageDisplayName(params.packageName),
    programText: params.programName,
  });
};

export const buildNameBesideProgramError = (params: {
  // Each as a person typed it.
  name: string;
  programText: string;
  // Of --package; null without it.
  packageText: string | null;
  call: RunCallRest;
}): BellError =>
{
  const programCall = formatOwnProgramCall(params.call, params.programText, ['--', params.name]);
  const namedCallText = params.packageText === null
    ? `\`${formatNamedCall(params.call, params.name)}\` to start the script or the program of that name`
    : `\`${
      formatPackageProgramCall({ call: params.call, packageText: params.packageText, programText: params.name })
    }\` to start the program of that name of the dependency`;

  return {
    code: 'invalid-request',
    message:
      `bell run takes either a name or --bin, and got both: the name "${params.name}" and the program "${params.programText}".`,
    fix: `Run \`${programCall}\` to hand "${params.name}" to the program, or ${namedCallText}${
      formatKeptArgumentsClause(params.call, 2)
    }.`,
  };
};

export const buildPackageWithoutNameError = (params: {
  // Each as a person typed it.
  packageText: string;
  // Of --bin, which may stand where the name was meant; null without it.
  programText: string | null;
  call: RunCallRest;
}): BellError =>
{
  const programCall = formatPackageProgramCall({
    call: params.call,
    packageText: params.packageText,
    programText: params.programText ?? 'serve',
  });

  return {
    code: 'invalid-request',
    message:
      `--package says which dependency a program comes from, and the call names no program of "${params.packageText}".`,
    fix: `Name the program behind the options, such as \`${programCall}\`${
      formatKeptArgumentsClause(params.call, 1)
    }. To run a program of the project itself, leave out \`--package\`.`,
  };
};

// The refusal of the options that say how a program is built; null for a call without one.
export const findScriptOptionError = (params: {
  name: ScriptName;
  options: { release: boolean; target: string | null; };
  call: RunCallRest;
}): BellError | null =>
{
  const optionTexts = [
    ...(params.options.release ? ['--release'] : []),
    ...(params.options.target === null ? [] : ['--target']),
  ];

  if (optionTexts.length === 0)
  {
    return null;
  }

  const argumentsClause = formatKeptArgumentsClause(params.call, 1);

  return {
    code: 'invalid-request',
    message: `${params.name} is a script of ${MANIFEST_FILE_NAME}, and a script takes no ${
      optionTexts.join(' and no ')
    }.`,
    fix: `To run the script, run \`${
      formatNamedCall({ ...params.call, variant: scriptVariant }, params.name)
    }\`${argumentsClause}. To run a program of that name, which the project may have too, run \`${
      formatOwnProgramCall(params.call, params.name, params.call.hasProgramArguments ? ['--'] : [])
    }\`${argumentsClause}.`,
  };
};

const formatNameList = (kindText: 'scripts' | 'programs', names: string[]): string =>
{
  return names.length === 0 ? `It has no ${kindText}.` : `Its ${kindText} are ${names.join(', ')}.`;
};

// The programs of the dependencies, each with its package, and what is broken in them; empty where there is neither.
const formatDependencySentences = (dependencies: DependencyPrograms[]): string[] =>
{
  const programTexts = dependencies.flatMap((dependency) =>
  {
    return dependency.programs.found.map(({ name }) => `${name} of ${formatPackageDisplayName(dependency.name)}`);
  });
  const faultSentences = dependencies.filter((dependency) => dependency.programs.faults.length > 0).map((dependency) =>
  {
    const packageText = formatPackageVersionDisplayName(dependency.name, dependency.version);

    return `In ${packageText}, ${dependency.programs.faults.join('; ')}.`;
  });

  return programTexts.length === 0
    ? faultSentences
    : [`The programs of its dependencies are ${programTexts.join(', ')}.`, ...faultSentences];
};

type NamedCall = {
  name: string;
  callText: string;
};

// In the order bell run looks for a name.
const listNamedCalls = (params: {
  call: RunCallRest;
  scriptNames: string[];
  programNames: ProgramName[];
  dependencies: DependencyPrograms[];
}): NamedCall[] =>
{
  return [
    ...params.scriptNames.map((name) =>
    {
      return { name: name, callText: formatNamedCall({ ...params.call, variant: scriptVariant }, name) };
    }),
    ...params.programNames.map((name) => ({ name: name, callText: formatNamedCall(params.call, name) })),
    ...params.dependencies.flatMap((dependency) =>
    {
      return dependency.programs.found.map(({ name }) =>
      {
        const callText = formatDependencyCall({ call: params.call, packageName: dependency.name, programName: name });

        return { name: name, callText: callText };
      });
    }),
  ];
};

// It says nothing of whether a published package has the name, since nothing asked the registry.
export const buildUnknownNameError = (params: {
  wantedName: string;
  call: RunCallRest;
  scriptNames: string[];
  programNames: ProgramName[];
  // The direct ones.
  dependencies: DependencyPrograms[];
  // The call of bell x that would run a package of the name; null where no package can have it.
  publishedCallText: string | null;
}): BellError =>
{
  const namedCalls = listNamedCalls(params);
  const closestName = findClosestName(params.wantedName, namedCalls.map((namedCall) => namedCall.name));
  const closestCall = namedCalls.find((namedCall) => namedCall.name === closestName);
  const [firstCall] = namedCalls;
  const fixes: string[] = [];

  if (closestCall !== undefined)
  {
    fixes.push(`Run \`${closestCall.callText}\`, the closest name${formatKeptArgumentsClause(params.call, 1)}.`);
  }
  else if (firstCall !== undefined)
  {
    // It says nothing of the arguments, which were meant for another program.
    fixes.push(`Name one of them, such as \`${firstCall.callText}\`.`);
  }
  else
  {
    fixes.push(`Add a script to \`scripts\` in ${MANIFEST_FILE_NAME}, which \`bell run\` then starts by its name.`);
  }

  if (params.publishedCallText !== null)
  {
    fixes.push(`For a published package, run \`${params.publishedCallText}\`.`);
  }

  const sentences = [
    `The project has no script and no program "${params.wantedName}".`,
    formatNameList('scripts', params.scriptNames),
    formatNameList('programs', params.programNames),
    ...formatDependencySentences(params.dependencies),
  ];

  return { code: 'program-not-found', message: sentences.join(' '), fix: fixes.join(' ') };
};
