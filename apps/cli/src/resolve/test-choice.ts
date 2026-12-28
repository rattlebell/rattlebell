import type { BellResult } from '@rattlebell/contract/errors';
import type { TestFileName } from '@rattlebell/contract/names';
import type { PackageTestFiles, ProofProject, TestTarget } from '@rattlebell/proof-system/proof-system';

import { commandCatalogue } from '@rattlebell/contract/commands';
import { formatPackageDisplayName, getRootProgramName } from '@rattlebell/contract/names';
import { getRootCrate, listProgramNames } from '@rattlebell/proof-system/proof-project';

import { buildInvalidArgumentsError } from '../command.ts';
import { findClosestName } from '../lib/closest-name.ts';
import { chooseProgram } from './program-choice.ts';

type TargetOptionLibrary = {
  name: '--lib';
};

type TargetOptionNamed = {
  name: '--bin' | '--test';
  // As a person typed it.
  text: string;
};

type TargetOption = TargetOptionLibrary | TargetOptionNamed;

export type TestCall = {
  // null for every target.
  targetOption: TargetOption | null;
  // null for every name.
  nameFilter: string | null;
};

type TestCallInput = {
  options: { lib: boolean; bin: string | null; test: string | null; };
  positionals: string[];
};

const buildCallError = (message: string): BellResult<never> =>
{
  return {
    success: false,
    error: buildInvalidArgumentsError({ name: 'test', description: commandCatalogue.test }, message),
  };
};

const listTargetOptions = (options: TestCallInput['options']): TargetOption[] =>
{
  const targetOptions: TargetOption[] = options.lib ? [{ name: '--lib' }] : [];

  if (options.bin !== null)
  {
    targetOptions.push({ name: '--bin', text: options.bin });
  }

  if (options.test !== null)
  {
    targetOptions.push({ name: '--test', text: options.test });
  }

  return targetOptions;
};

// What the arguments ask for, before anything of the project is read.
export const parseTestCall = (input: TestCallInput): BellResult<TestCall> =>
{
  // Only what stands behind a `--` arrives here with a hyphen, since bell reads every other option itself.
  const optionText = input.positionals.find((positional) => positional.startsWith('-'));

  if (optionText !== undefined)
  {
    return buildCallError(
      `bell passes nothing on to the test program, but got: ${optionText}. \`--include-ignored\` is an option of bell test itself, which stands before any \`--\`.`,
    );
  }

  const [targetOption = null, ...otherTargetOptions] = listTargetOptions(input.options);

  if (targetOption !== null && otherTargetOptions.length > 0)
  {
    const namesText = [targetOption, ...otherTargetOptions].map((option) => option.name).join(' and ');

    return buildCallError(`bell test takes one of --lib, --bin, and --test, but got: ${namesText}.`);
  }

  const [nameFilter = null, ...otherNames] = input.positionals;

  if (otherNames.length > 0)
  {
    return buildCallError(`bell test takes one name, but got: ${input.positionals.join(' ')}.`);
  }

  if (nameFilter !== null && nameFilter.trim() === '')
  {
    return buildCallError('The name of the tests to run is empty.');
  }

  return { success: true, value: { targetOption: targetOption, nameFilter: nameFilter } };
};

// The fix for a name nothing has, with the call for the name it most likely means.
const formatClosestNameFix = (params: {
  optionName: TargetOptionNamed['name'];
  wantedName: string;
  names: [string, ...string[]];
}): string =>
{
  const closestName = findClosestName(params.wantedName, params.names);
  const formatCall = (name: string): string => `\`bell test ${params.optionName} ${name}\``;

  return closestName === null
    ? `Name one of them, such as ${formatCall(params.names[0])}.`
    : `Run ${formatCall(closestName)}, the closest name.`;
};

const buildUnknownTargetError = (message: string, fix: string): BellResult<never> =>
{
  return { success: false, error: { code: 'invalid-request', message: message, fix: fix } };
};

const chooseLibrary = (project: ProofProject): BellResult<TestTarget> =>
{
  const rootCrate = getRootCrate(project);

  return rootCrate.kind === 'library'
    ? { success: true, value: { kind: 'library' } }
    : buildUnknownTargetError(
      `${formatPackageDisplayName(rootCrate.name)} is a program, so it has no library to test.`,
      `Run \`bell test --bin ${
        getRootProgramName(rootCrate.name)
      }\` for the tests of the program, or leave out \`--lib\` to run every test.`,
    );
};

const chooseTestedProgram = (project: ProofProject, wantedName: string): BellResult<TestTarget> =>
{
  const packageName = getRootCrate(project).name;
  const packageText = formatPackageDisplayName(packageName);
  const [firstName, ...otherNames] = listProgramNames(project);

  if (firstName === undefined)
  {
    return buildUnknownTargetError(
      `${packageText} is a library without a program, so there is no program "${wantedName}" to test.`,
      'Run `bell test --lib` for the tests of the library, or leave out `--bin` to run every test.',
    );
  }

  const program = chooseProgram({
    packageName: packageName,
    programNames: [firstName, ...otherNames],
    wantedName: wantedName,
    packageText: packageText,
    formatCall: (programName) => `bell test --bin ${programName}`,
    unknownNameCode: 'invalid-request',
  });

  if (program.success)
  {
    return { success: true, value: { kind: 'program', name: program.value } };
  }

  return buildUnknownTargetError(
    program.error.message,
    formatClosestNameFix({ optionName: '--bin', wantedName: wantedName, names: [firstName, ...otherNames] }),
  );
};

const chooseTestFile = (testFileNames: TestFileName[], wantedName: string): BellResult<TestTarget> =>
{
  const testFileName = testFileNames.find((name) => name === wantedName);

  if (testFileName !== undefined)
  {
    return { success: true, value: { kind: 'test-file', name: testFileName } };
  }

  const [firstName, ...otherNames] = testFileNames;

  if (firstName === undefined)
  {
    return buildUnknownTargetError(
      `The project has no test file "${wantedName}". It has no file of tests in tests/.`,
      'Write one, such as tests/volume.rt for `bell test --test volume`, or leave out `--test` to run every test.',
    );
  }

  return buildUnknownTargetError(
    `The project has no test file "${wantedName}". It has ${testFileNames.join(', ')}.`,
    formatClosestNameFix({ optionName: '--test', wantedName: wantedName, names: [firstName, ...otherNames] }),
  );
};

// Where the call wants tests to run, as the project has it; null for every target.
export const chooseTestTarget = (params: {
  targetOption: TargetOption | null;
  project: ProofProject;
  testFiles: PackageTestFiles;
}): BellResult<TestTarget | null> =>
{
  if (params.targetOption === null)
  {
    return { success: true, value: null };
  }

  switch (params.targetOption.name)
  {
    case '--lib':
      return chooseLibrary(params.project);
    case '--bin':
      return chooseTestedProgram(params.project, params.targetOption.text);
    case '--test':
      return chooseTestFile(params.testFiles.found, params.targetOption.text);
  }
};
