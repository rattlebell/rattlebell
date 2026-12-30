import type { BellResult } from '@rattlebell/contract/errors';
import type { TestFileName } from '@rattlebell/contract/names';
import type { PackageTestFiles, ProofProject, TestFilter, TestTarget } from '@rattlebell/proof-system/proof-system';

import type { Command } from '../command.ts';

import { formatPackageDisplayName, getRootProgramName } from '@rattlebell/contract/names';
import { getRootCrate, listProgramNames } from '@rattlebell/proof-system/proof-project';

import { refuseArguments } from '../command.ts';
import { listOptionWords, quoteShellArgument } from '../lib/shell-arguments.ts';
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

export type TestCommandText = 'bell test' | `bell test ${string}`;

// Keep the selection and exit policy in a retry, even when correcting a target. Leave out the
// report path and --overwrite so the suggested command cannot replace a file.
export const formatTestCommand = (input: TestCallInput, target: TargetOption | null): TestCommandText =>
{
  const { options } = input;
  const words = listOptionWords({ release: options.release, jobs: options.jobs, shard: options.shard });

  if (target !== null)
  {
    words.push(target.name);

    if ('text' in target)
    {
      words.push(quoteShellArgument(target.text));
    }
  }

  if (options.doc === false)
  {
    words.push('--no-doc');
  }

  words.push(
    ...listOptionWords({
      'include-ignored': options['include-ignored'],
      'ignored': options.ignored,
      'list': options.list,
      'fail-on-empty': options['fail-on-empty'],
      'fail-fast': options['fail-fast'],
      'exact': options.exact,
      'skip': options.skip,
    }),
    ...input.positionals.map(quoteShellArgument),
  );

  return words.length === 0 ? 'bell test' : `bell test ${words.join(' ')}`;
};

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

  if (targetOption !== null && input.options.shard !== null)
  {
    return refuseArguments(
      'test',
      `--shard divides targets. Leave out ${targetOption.name} to take a shard of the project.`,
    );
  }

  if (input.options.list && input.options['fail-on-empty'])
  {
    return refuseArguments('test', 'bell test --list takes no --fail-on-empty. Listing runs no test.');
  }

  if (input.options['fail-fast'] && input.options.list)
  {
    return refuseArguments('test', 'bell test --list takes no --fail-fast. Listing runs no test.');
  }

  if (input.options['fail-fast'] && input.options.doc === true)
  {
    return refuseArguments('test', 'bell test --doc takes no --fail-fast. The compiler runs examples together.');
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

  const skip = input.options.skip;

  if (skip !== null && skip.some((word) => word.trim() === ''))
  {
    return refuseArguments('test', '--skip needs a nonempty test name or part of one.');
  }

  if (input.options.doc === true && skip !== null)
  {
    return refuseArguments('test', 'bell test --doc takes no --skip. Only test functions can be excluded by name.');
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
        ...(skip === null ? {} : { skipFilters: skip }),
      },
    },
  };
};

const buildUnknownTargetError = (message: string, fix: string): BellResult<never> =>
{
  return { success: false, error: { code: 'invalid-request', message: message, fix: fix } };
};

const describeAllTests = (input: TestCallInput): string =>
{
  const action = input.options.list ? 'list' : 'run';
  const filtered = input.positionals.length > 0 || input.options.ignored || input.options.doc === false;

  return filtered ? `${action} matching tests across all targets` : `${action} every test`;
};

const chooseLibrary = (
  project: ProofProject,
  option: TargetOptionLibrary['name'],
  input: TestCallInput,
): BellResult<TestTarget> =>
{
  const rootCrate = getRootCrate(project);

  // Both targets mean the internal crates of the package too, which a program can have.
  return rootCrate.kind === 'library' || rootCrate.internalCrates.found.length > 0
    ? { success: true, value: { kind: option === '--lib' ? 'library' : 'documentation' } }
    : buildUnknownTargetError(
      `${formatPackageDisplayName(rootCrate.name)} is a program, so it has no library to test.`,
      `Run \`${
        formatTestCommand(input, { name: '--bin', text: getRootProgramName(rootCrate.name) })
      }\` for the tests of the program, or leave out \`${option}\` to ${describeAllTests(input)}.`,
    );
};

const chooseTestedProgram = (
  project: ProofProject,
  wantedName: string,
  input: TestCallInput,
): BellResult<TestTarget> =>
{
  const packageText = formatPackageDisplayName(getRootCrate(project).name);
  const [firstName, ...otherNames] = listProgramNames(project);

  if (firstName === undefined)
  {
    return buildUnknownTargetError(
      `${packageText} is a library without a program, so there is no program "${wantedName}" to test.`,
      `Run \`${formatTestCommand(input, { name: '--lib' })}\` for the tests of the library, or leave out \`--bin\` to ${
        describeAllTests(input)
      }.`,
    );
  }

  const programName = chooseNamed({
    wantedName: wantedName,
    names: [firstName, ...otherNames],
    messageStart: `${packageText} has no program`,
    formatCall: (name) => formatTestCommand(input, { name: '--bin', text: name }),
    closestCallClause: '',
    unknownNameCode: 'invalid-request',
  });

  return programName.success
    ? { success: true, value: { kind: 'program', name: programName.value } }
    : programName;
};

const chooseTestFile = (
  testFileNames: TestFileName[],
  wantedName: string,
  input: TestCallInput,
): BellResult<TestTarget> =>
{
  const [firstName, ...otherNames] = testFileNames;

  if (firstName === undefined)
  {
    return buildUnknownTargetError(
      `The project has no test file "${wantedName}". It has no file of tests in tests/.`,
      `Write one, such as tests/volume.rt for \`${
        formatTestCommand(input, { name: '--test', text: 'volume' })
      }\`, or leave out \`--test\` to ${describeAllTests(input)}.`,
    );
  }

  const testFileName = chooseNamed({
    wantedName: wantedName,
    names: [firstName, ...otherNames],
    messageStart: 'The project has no test file',
    formatCall: (name) => formatTestCommand(input, { name: '--test', text: name }),
    closestCallClause: '',
    unknownNameCode: 'invalid-request',
  });

  return testFileName.success
    ? { success: true, value: { kind: 'test-file', name: testFileName.value } }
    : testFileName;
};

// Where the call wants tests to run, as the project has it; null for every target.
export const chooseTestTarget = (params: {
  input: TestCallInput;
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
      return chooseLibrary(params.project, params.targetOption.name, params.input);
    case '--bin':
      return chooseTestedProgram(params.project, params.targetOption.text, params.input);
    case '--test':
      return chooseTestFile(params.testFiles.found, params.targetOption.text, params.input);
  }
};
