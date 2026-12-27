import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { ProgramName, ScriptName } from '@rattlebell/contract/names';

import type { BuildVariant } from './build-command.ts';

import { PROVING_COMPILER_TARGET } from '@rattlebell/contract/compilers';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';

import { findClosestName } from '../lib/closest-name.ts';
import { buildNamedRunCommand } from './build-command.ts';

type RunRequestDefault = {
  kind: 'default';
};

type RunRequestOwnProgram = {
  kind: 'own-program';
  // Of --bin, as a person typed it.
  programText: string;
};

type RunRequestNamed = {
  kind: 'named';
  // As a person typed it.
  name: string;
};

export type RunRequest = RunRequestDefault | RunRequestOwnProgram | RunRequestNamed;

// What a fix that suggests another form of the same call keeps of it.
export type RunCallRest = {
  variant: BuildVariant;
  registryOptionWords: string[];
  programArguments: string[];
};

// A script takes no option that says how a program is built.
const scriptVariant: BuildVariant = { mode: 'development', target: PROVING_COMPILER_TARGET };

const formatNamedCall = (call: RunCallRest, name: string): string =>
{
  return buildNamedRunCommand(call.variant, [...call.registryOptionWords, name, ...call.programArguments]).text;
};

const formatOwnProgramCall = (call: RunCallRest, programText: string): string =>
{
  const argumentWords = call.programArguments.length === 0 ? [] : ['--', ...call.programArguments];

  return buildNamedRunCommand(call.variant, [
    ...call.registryOptionWords,
    '--bin',
    programText,
    ...argumentWords,
  ]).text;
};

export const parseRunRequest = (params: {
  // The name, or nothing.
  positionals: string[];
  programText: string | null;
  call: RunCallRest;
}): BellResult<RunRequest> =>
{
  const { programText, call } = params;
  const [name] = params.positionals;

  if (name === undefined)
  {
    return {
      success: true,
      value: programText === null ? { kind: 'default' } : { kind: 'own-program', programText: programText },
    };
  }

  if (programText === null)
  {
    return { success: true, value: { kind: 'named', name: name } };
  }

  const programCall = formatOwnProgramCall(
    { ...call, programArguments: [name, ...call.programArguments] },
    programText,
  );

  return {
    success: false,
    error: {
      code: 'invalid-request',
      message:
        `bell run takes either a name or --bin, and got both: the name "${name}" and the program "${programText}".`,
      fix: `Run \`${programCall}\` to hand "${name}" to the program, or \`${
        formatNamedCall(call, name)
      }\` to start the script or the program of that name.`,
    },
  };
};

// The refusal of the options that say how a program is built; null for a call without one.
export const findScriptOptionError = (params: {
  name: ScriptName;
  options: { release: boolean; target: string | null; };
  call: RunCallRest;
}): BellError | null =>
{
  const { name, call } = params;
  const optionTexts = [
    ...(params.options.release ? ['--release'] : []),
    ...(params.options.target === null ? [] : ['--target']),
  ];

  if (optionTexts.length === 0)
  {
    return null;
  }

  return {
    code: 'invalid-request',
    message: `${name} is a script of ${MANIFEST_FILE_NAME}, and a script takes no ${optionTexts.join(' and no ')}.`,
    fix: `Run \`${
      formatNamedCall({ ...call, variant: scriptVariant }, name)
    }\` to run the script. Where the project has a program of that name too, \`${
      formatOwnProgramCall(call, name)
    }\` runs the program.`,
  };
};

const formatNameList = (kindText: 'scripts' | 'programs', names: string[]): string =>
{
  return names.length === 0 ? `It has no ${kindText}.` : `Its ${kindText} are ${names.join(', ')}.`;
};

// It says nothing of whether a published package has the name, since nothing asked the registry.
export const buildUnknownNameError = (params: {
  wantedName: string;
  variant: BuildVariant;
  scriptNames: ScriptName[];
  programNames: ProgramName[];
  // The call of bell x that would run a package of the name; null where no package can have it.
  publishedCallText: string | null;
}): BellError =>
{
  const { wantedName } = params;
  const scriptNames: string[] = params.scriptNames;
  const names = [...scriptNames, ...params.programNames];
  const formatCall = (name: string): string =>
  {
    return buildNamedRunCommand(scriptNames.includes(name) ? scriptVariant : params.variant, [name]).text;
  };
  const closestName = findClosestName(wantedName, names);
  const [firstName] = names;
  const fixes: string[] = [];

  if (closestName !== null)
  {
    fixes.push(`Run \`${formatCall(closestName)}\`, the closest name.`);
  }
  else if (firstName !== undefined)
  {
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
    message: `The project has no script and no program "${wantedName}". ${formatNameList('scripts', scriptNames)} ${
      formatNameList('programs', params.programNames)
    }`,
    fix: fixes.join(' '),
  };
};
