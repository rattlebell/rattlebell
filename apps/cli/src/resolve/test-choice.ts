import type { BellResult } from '@rattlebell/contract/errors';
import type { TestFileName } from '@rattlebell/contract/names';
import type { PackageTestFiles, ProofProject, TestFilter, TestTarget } from '@rattlebell/proof-system/proof-system';

import type { Command } from '../command.ts';

import { formatPackageDisplayName, getRootProgramName } from '@rattlebell/contract/names';
import { getRootCrate, listProgramNames } from '@rattlebell/proof-system/proof-project';

import { refuseArguments } from '../command.ts';
import { chooseNamed } from './name-choice.ts';

type TargetOptionLibrary = {
  name: '--lib' | '--doc';
};

type TargetOptionNamed = {
  name: '--bin' | '--test';
  // As a person typed it.
  text: string;
};

type TargetOption = TargetOptionLibrary | TargetOptionNamed;

type TestCall = {
  // null for every target.
  targetOption: TargetOption | null;
  filter: TestFilter;
};

type TestCallInput = Parameters<Command<'test', unknown>['run']>[0];

const listTargetOptions = (options: TestCallInput['options']): TargetOption[] =>
{
  const targetOptions: TargetOption[] = options.lib ? [{ name: '--lib' }] : [];

  if (options.doc === true)
  {
    targetOptions.push({ name: '--doc' });
  }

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
    return refuseArguments(
      'test',
      `bell passes nothing on to the test program, but got: ${optionText}. \`--include-ignored\` is an option of bell test itself, which stands before any \`--\`.`,
    );
  }

  const [targetOption = null, ...otherTargetOptions] = listTargetOptions(input.options);

  if (targetOption !== null && otherTargetOptions.length > 0)
  {
    const namesText = [targetOption, ...otherTargetOptions].map((option) => option.name).join(' and ');

    return refuseArguments('test', `bell test takes one of --lib, --doc, --bin, and --test, but got: ${namesText}.`);
  }

  if (input.options.list && input.options['fail-on-empty'])
  {
    return refuseArguments('test', 'bell test --list takes no --fail-on-empty. Listing runs no test.');
  }

  if (input.options.list && input.options.junit !== null)
  {
    return refuseArguments('test', 'Choose either --list or --junit. Only a run writes a report.');
  }

  if (input.options.junit === '')
  {
    return refuseArguments('test', '--junit needs the path of a file.');
  }

  if (input.options.overwrite && input.options.junit === null)
  {
    return refuseArguments('test', 'Only --junit writes a file, so --overwrite needs --junit.');
  }

  if (input.options.ignored && input.options['include-ignored'])
  {
    return refuseArguments('test', 'Choose either --ignored or --include-ignored for bell test.');
  }

  if (input.options.doc === true && input.options.exact)
  {
    return refuseArguments('test', 'bell test --doc takes no --exact. Only test functions can match a full name.');
  }

  if (input.options.doc === true && (input.options['include-ignored'] || input.options.ignored))
  {
    const option = input.options.ignored ? '--ignored' : '--include-ignored';
    return refuseArguments(
      'test',
      `bell test --doc takes no ${option}. An example marked ignore always stays out.`,
    );
  }

  const [nameFilter = null, ...otherNames] = input.positionals;

  if (otherNames.length > 0)
  {
    return refuseArguments('test', `bell test takes one name, but got: ${input.positionals.join(' ')}.`);
  }

  if (nameFilter !== null && nameFilter.trim() === '')
  {
    return refuseArguments('test', 'The name of the tests to run is empty.');
  }

  if (input.options.exact && nameFilter === null)
  {
    return refuseArguments('test', 'bell test --exact needs the full name of a test function.');
  }

  const ignored = input.options['include-ignored'] ? 'include' : 'exclude';

  return {
    success: true,
    value: {
      targetOption: targetOption,
      filter: {
        nameFilter: nameFilter,
        exact: input.options.exact,
        ignored: input.options.ignored ? 'only' : ignored,
        ...(input.options.doc === false ? { skipExamples: true } : {}),
      },
    },
  };
};

const buildUnknownTargetError = (message: string, fix: string): BellResult<never> =>
{
  return { success: false, error: { code: 'invalid-request', message: message, fix: fix } };
};

const chooseLibrary = (project: ProofProject, option: TargetOptionLibrary['name']): BellResult<TestTarget> =>
{
  const rootCrate = getRootCrate(project);

  // Both targets mean the internal crates of the package too, which a program can have.
  return rootCrate.kind === 'library' || rootCrate.internalCrates.found.length > 0
    ? { success: true, value: { kind: option === '--lib' ? 'library' : 'documentation' } }
    : buildUnknownTargetError(
      `${formatPackageDisplayName(rootCrate.name)} is a program, so it has no library to test.`,
      `Run \`bell test --bin ${
        getRootProgramName(rootCrate.name)
      }\` for the tests of the program, or leave out \`${option}\` to run every test.`,
    );
};

const chooseTestedProgram = (project: ProofProject, wantedName: string): BellResult<TestTarget> =>
{
  const packageText = formatPackageDisplayName(getRootCrate(project).name);
  const [firstName, ...otherNames] = listProgramNames(project);

  if (firstName === undefined)
  {
    return buildUnknownTargetError(
      `${packageText} is a library without a program, so there is no program "${wantedName}" to test.`,
      'Run `bell test --lib` for the tests of the library, or leave out `--bin` to run every test.',
    );
  }

  const programName = chooseNamed({
    wantedName: wantedName,
    names: [firstName, ...otherNames],
    messageStart: `${packageText} has no program`,
    formatCall: (name) => `bell test --bin ${name}`,
    closestCallClause: '',
    unknownNameCode: 'invalid-request',
  });

  return programName.success
    ? { success: true, value: { kind: 'program', name: programName.value } }
    : programName;
};

const chooseTestFile = (testFileNames: TestFileName[], wantedName: string): BellResult<TestTarget> =>
{
  const [firstName, ...otherNames] = testFileNames;

  if (firstName === undefined)
  {
    return buildUnknownTargetError(
      `The project has no test file "${wantedName}". It has no file of tests in tests/.`,
      'Write one, such as tests/volume.rt for `bell test --test volume`, or leave out `--test` to run every test.',
    );
  }

  const testFileName = chooseNamed({
    wantedName: wantedName,
    names: [firstName, ...otherNames],
    messageStart: 'The project has no test file',
    formatCall: (name) => `bell test --test ${name}`,
    closestCallClause: '',
    unknownNameCode: 'invalid-request',
  });

  return testFileName.success
    ? { success: true, value: { kind: 'test-file', name: testFileName.value } }
    : testFileName;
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
    case '--doc':
      return chooseLibrary(params.project, params.targetOption.name);
    case '--bin':
      return chooseTestedProgram(params.project, params.targetOption.text);
    case '--test':
      return chooseTestFile(params.testFiles.found, params.targetOption.text);
  }
};
