import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageName, ProgramName } from '@rattlebell/contract/names';

import type { TargetOptionText } from './build-target.ts';

import { formatPackageDisplayName, getRootProgramName } from '@rattlebell/contract/names';

type PackagePrograms = {
  packageName: PackageName;
  programNames: ProgramName[];
};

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

const buildNoProgramError = (packageName: PackageName, targetOption: TargetOptionText): BellError =>
{
  return {
    code: 'invalid-request',
    message: `${formatPackageDisplayName(packageName)} is a library, so there is no program to run.`,
    fix:
      `Run \`bell build${targetOption}\` to compile the library, or \`bell run${targetOption}\` in a project that has a program: at its root, such as src/main.rt, or beside it, such as bins/serve/src/main.rt.`,
  };
};

export const chooseProgram = (
  params: PackagePrograms & {
    // As a person typed it; null where nobody named one.
    wantedName: string | null;
    // Of the `bell run` that takes the program, for the commands a fix names.
    targetOption: TargetOptionText;
  },
): BellResult<ProgramName> =>
{
  const packageText = formatPackageDisplayName(params.packageName);
  const [firstName] = params.programNames;

  if (firstName === undefined)
  {
    return { success: false, error: buildNoProgramError(params.packageName, params.targetOption) };
  }

  const namesText = params.programNames.join(', ');
  const commandText = `bell run${params.targetOption}`;

  if (params.wantedName !== null)
  {
    const wantedProgramName = params.programNames.find((name) => name === params.wantedName);

    return wantedProgramName === undefined
      ? {
        success: false,
        error: {
          code: 'invalid-request',
          message: `${packageText} has no program "${params.wantedName}". It has ${namesText}.`,
          fix: `Name one of them, such as \`${commandText} --bin ${firstName}\`.`,
        },
      }
      : { success: true, value: wantedProgramName };
  }

  const defaultName = findDefaultProgramName(params);

  return defaultName === null
    ? {
      success: false,
      error: {
        code: 'invalid-request',
        message: `${packageText} has several programs, and none is named like it: ${namesText}.`,
        fix: `Name the one to run, such as \`${commandText} --bin ${firstName}\`.`,
      },
    }
    : { success: true, value: defaultName };
};
