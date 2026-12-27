import type { BellError } from '@rattlebell/contract/errors';
import type { PackageName, ProgramName } from '@rattlebell/contract/names';

import { getRootProgramName } from '@rattlebell/contract/names';

type PackagePrograms = {
  packageName: PackageName;
  programNames: ProgramName[];
};

type NamesToChooseFrom = [ProgramName, ...ProgramName[]];

type ProgramChoiceChosen = {
  kind: 'chosen';
  name: ProgramName;
};

type ProgramChoiceNoProgram = {
  kind: 'no-program';
};

type ProgramChoiceUnknownName = {
  kind: 'unknown-name';
  // As a person typed it.
  wantedName: string;
  programNames: NamesToChooseFrom;
};

// Nobody named one, and none is named like the package.
type ProgramChoiceSeveral = {
  kind: 'several';
  programNames: NamesToChooseFrom;
};

export type ProgramChoice =
  | ProgramChoiceChosen
  | ProgramChoiceNoProgram
  | ProgramChoiceUnknownName
  | ProgramChoiceSeveral;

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

export const chooseProgram = (
  params: PackagePrograms & {
    // As a person typed it; null where nobody named one.
    wantedName: string | null;
  },
): ProgramChoice =>
{
  const [firstName, ...otherNames] = params.programNames;

  if (firstName === undefined)
  {
    return { kind: 'no-program' };
  }

  const programNames: NamesToChooseFrom = [firstName, ...otherNames];

  if (params.wantedName !== null)
  {
    const wantedProgramName = programNames.find((name) => name === params.wantedName);

    return wantedProgramName === undefined
      ? { kind: 'unknown-name', wantedName: params.wantedName, programNames: programNames }
      : { kind: 'chosen', name: wantedProgramName };
  }

  const defaultName = findDefaultProgramName(params);

  return defaultName === null
    ? { kind: 'several', programNames: programNames }
    : { kind: 'chosen', name: defaultName };
};

// The code of the error is a matter of the command.
export const buildOpenChoiceTexts = (params: {
  choice: ProgramChoiceUnknownName | ProgramChoiceSeveral;
  packageText: string;
  // The call of the command that names the program.
  formatCall: (programName: ProgramName) => string;
}): Pick<BellError, 'message' | 'fix'> =>
{
  const namesText = params.choice.programNames.join(', ');
  const exampleText = `\`${params.formatCall(params.choice.programNames[0])}\``;

  switch (params.choice.kind)
  {
    case 'unknown-name':
      return {
        message: `${params.packageText} has no program "${params.choice.wantedName}". It has ${namesText}.`,
        fix: `Name one of them, such as ${exampleText}.`,
      };
    case 'several':
      return {
        message: `${params.packageText} has several programs, and none is named like it: ${namesText}.`,
        fix: `Name the one to run, such as ${exampleText}.`,
      };
  }
};
