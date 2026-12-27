import type { BellError } from '@rattlebell/contract/errors';
import type { ProgramName, ScriptName } from '@rattlebell/contract/names';

import type { BuildVariant } from './build-command.ts';

import { PROVING_COMPILER_TARGET } from '@rattlebell/contract/compilers';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';

import { findClosestName } from '../lib/closest-name.ts';
import { buildNamedRunCommand } from './build-command.ts';

// What a fix that suggests another form of the same call keeps of it. An argument may be a secret, such as a password,
// so no error shows one, and each fix says instead that the arguments stay.
export type RunCallRest = {
  variant: BuildVariant;
  registryOptionWords: string[];
  hasProgramArguments: boolean;
};

// A script takes no option that says how a program is built.
const scriptVariant: BuildVariant = { mode: 'development', target: PROVING_COMPILER_TARGET };

const formatNamedCall = (call: RunCallRest, name: string): string =>
{
  return buildNamedRunCommand(call.variant, [...call.registryOptionWords, name]).text;
};

const formatOwnProgramCall = (call: RunCallRest, programText: string, endWords: string[]): string =>
{
  return buildNamedRunCommand(call.variant, [...call.registryOptionWords, '--bin', programText, ...endWords]).text;
};

export const buildNameBesideProgramError = (params: {
  // Both as a person typed them.
  name: string;
  programText: string;
  call: RunCallRest;
}): BellError =>
{
  const programCall = formatOwnProgramCall(params.call, params.programText, ['--', params.name]);
  const argumentsText = params.call.hasProgramArguments ? ', each with the same arguments behind it' : '';

  return {
    code: 'invalid-request',
    message:
      `bell run takes either a name or --bin, and got both: the name "${params.name}" and the program "${params.programText}".`,
    fix: `Run \`${programCall}\` to hand "${params.name}" to the program, or \`${
      formatNamedCall(params.call, params.name)
    }\` to start the script or the program of that name${argumentsText}.`,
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

  const argumentsText = params.call.hasProgramArguments ? ' with the same arguments' : '';

  return {
    code: 'invalid-request',
    message: `${params.name} is a script of ${MANIFEST_FILE_NAME}, and a script takes no ${
      optionTexts.join(' and no ')
    }.`,
    fix: `Run \`${
      formatNamedCall({ ...params.call, variant: scriptVariant }, params.name)
    }\`${argumentsText} to run the script. Where the project has a program of that name too, \`${
      formatOwnProgramCall(params.call, params.name, params.call.hasProgramArguments ? ['--'] : [])
    }\`${argumentsText} runs the program.`,
  };
};

const formatNameList = (kindText: 'scripts' | 'programs', names: string[]): string =>
{
  return names.length === 0 ? `It has no ${kindText}.` : `Its ${kindText} are ${names.join(', ')}.`;
};

// It says nothing of whether a published package has the name, since nothing asked the registry.
export const buildUnknownNameError = (params: {
  wantedName: string;
  call: RunCallRest;
  scriptNames: string[];
  programNames: ProgramName[];
  // The call of bell x that would run a package of the name; null where no package can have it.
  publishedCallText: string | null;
}): BellError =>
{
  const names = [...params.scriptNames, ...params.programNames];
  const formatCall = (name: string): string =>
  {
    const variant = params.scriptNames.includes(name) ? scriptVariant : params.call.variant;

    return formatNamedCall({ ...params.call, variant: variant }, name);
  };
  const closestName = findClosestName(params.wantedName, names);
  const [firstName] = names;
  const fixes: string[] = [];

  if (closestName !== null)
  {
    const argumentsText = params.call.hasProgramArguments ? ', with the same arguments' : '';

    fixes.push(`Run \`${formatCall(closestName)}\`, the closest name${argumentsText}.`);
  }
  else if (firstName !== undefined)
  {
    // It says nothing of the arguments, which were meant for another program.
    fixes.push(`Name one of them, such as \`${formatCall(firstName)}\`.`);
  }
  else
  {
    fixes.push(`Add a script to \`scripts\` in ${MANIFEST_FILE_NAME}, which \`bell run\` then starts by its name.`);
  }

  if (params.publishedCallText !== null)
  {
    fixes.push(`For a published package, run \`${params.publishedCallText}\`.`);
  }

  return {
    code: 'program-not-found',
    message: `The project has no script and no program "${params.wantedName}". ${
      formatNameList('scripts', params.scriptNames)
    } ${formatNameList('programs', params.programNames)}`,
    fix: fixes.join(' '),
  };
};
