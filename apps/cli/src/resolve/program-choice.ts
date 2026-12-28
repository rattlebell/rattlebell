import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageName, ProgramName } from '@rattlebell/contract/names';

import { getRootProgramName } from '@rattlebell/contract/names';

import { chooseNamed } from './name-choice.ts';

type PackagePrograms = {
  packageName: PackageName;
  programNames: ProgramName[];
};

export type ProgramNamesToChooseFrom = [ProgramName, ...ProgramName[]];

// The program a command takes where nobody names one: the only one, or among several the one named like the package.
// null where neither says which.
export const findDefaultProgramName = (programs: PackagePrograms): ProgramName | null =>
{
  const [firstName, ...otherNames] = programs.programNames;

  if (firstName !== undefined && otherNames.length === 0)
  {
    return firstName;
  }

  const packageProgramName = getRootProgramName(programs.packageName);

  return programs.programNames.includes(packageProgramName) ? packageProgramName : null;
};

export const chooseProgram = (params: {
  packageName: PackageName;
  programNames: ProgramNamesToChooseFrom;
  // As a person typed it; null where nobody named one.
  wantedName: string | null;
  // The package in the message of an error, such as "@acme/http 1.2.0".
  packageText: string;
  // The call of the command that names the program.
  formatCall: (programName: ProgramName) => string;
  // As formatKeptArgumentsClause of run-choice.ts words it; empty for a command that takes no arguments for a program.
  keptArgumentsClause: string;
  // `bell run` keeps the invalid-request its released versions answer.
  unknownNameCode: 'invalid-request' | 'program-not-found';
}): BellResult<ProgramName> =>
{
  if (params.wantedName !== null)
  {
    return chooseNamed({
      wantedName: params.wantedName,
      names: params.programNames,
      messageStart: `${params.packageText} has no program`,
      formatCall: params.formatCall,
      closestCallClause: params.keptArgumentsClause,
      unknownNameCode: params.unknownNameCode,
    });
  }

  const defaultName = findDefaultProgramName(params);

  return defaultName === null
    ? {
      success: false,
      error: {
        code: 'invalid-request',
        message: `${params.packageText} has several programs, and none is named like it: ${
          params.programNames.join(', ')
        }.`,
        fix: `Name the one to run, such as \`${params.formatCall(params.programNames[0])}\`.`,
      },
    }
    : { success: true, value: defaultName };
};
