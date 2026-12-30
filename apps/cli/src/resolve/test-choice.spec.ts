import { describe, expect, it } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageTestFiles, ProofProject, TestTarget } from '@rattlebell/proof-system/proof-system';

import { testFileNameSchema } from '@rattlebell/contract/names';
import { buildSpecInternalCrate, buildSpecProgram } from '@rattlebell/proof-system/proof-crate.fixtures';
import { buildProofProject } from '@rattlebell/proof-system/proof-project';

import { getSpecError } from '../testing/bell-result.ts';
import { buildSpecCrateManifest, buildSpecManifestCrate } from '../testing/project-crates.ts';
import { chooseTestTarget, parseTestCall } from './test-choice.ts';

type TestCallInput = Parameters<typeof parseTestCall>[0];
type TargetOption = Parameters<typeof chooseTestTarget>[0]['targetOption'];

const buildInput = (options: Partial<TestCallInput['options']>, positionals: string[] = []): TestCallInput =>
{
  return {
    options: {
      'release': false,
      'jobs': null,
      'shard': null,
      'lib': false,
      'doc': null,
      'bin': null,
      'test': null,
      'include-ignored': false,
      'ignored': false,
      'exact': false,
      'skip': null,
      'list': false,
      'fail-on-empty': false,
      'fail-fast': false,
      'junit': null,
      'overwrite': false,
      ...options,
    },
    positionals: positionals,
  };
};

describe('parseTestCall', () =>
{
  it.each([
    { title: 'everything', input: buildInput({}), expected: { targetOption: null, nameFilter: null } },
    {
      title: 'a name beside a program',
      input: buildInput({ bin: 'serve' }, ['tests::rounds']),
      expected: { targetOption: { name: '--bin', text: 'serve' }, nameFilter: 'tests::rounds' },
    },
    {
      title: 'the library',
      input: buildInput({ lib: true }),
      expected: { targetOption: { name: '--lib' }, nameFilter: null },
    },
    {
      title: 'the examples of the library',
      input: buildInput({ doc: true }, ['volume']),
      expected: { targetOption: { name: '--doc' }, nameFilter: 'volume' },
    },
    {
      title: 'a test file',
      input: buildInput({ test: 'volume' }),
      expected: { targetOption: { name: '--test', text: 'volume' }, nameFilter: null },
    },
  ])('reads $title', ({ input, expected }) =>
  {
    expect(parseTestCall(input)).toEqual({
      success: true,
      value: {
        targetOption: expected.targetOption,
        filter: { nameFilter: expected.nameFilter, exact: false, ignored: 'exclude' },
      },
    });
  });

  it.each([
    { name: '--lib', options: { lib: true } },
    { name: '--doc', options: { doc: true } },
    { name: '--bin', options: { bin: 'serve' } },
    { name: '--test', options: { test: 'smoke' } },
  ])('refuses to split a single target chosen by $name', ({ name, options }) =>
  {
    const error = getSpecError(parseTestCall(buildInput({ ...options, shard: '2/3' })));

    expect(error.code).toBe('invalid-request');
    expect(error.message).toContain('--shard');
    expect(error.message).toContain(name);
  });

  it('asks for functions across every target with --no-doc', () =>
  {
    expect(parseTestCall(buildInput({ doc: false }, ['volume']))).toEqual({
      success: true,
      value: {
        targetOption: null,
        filter: { nameFilter: 'volume', exact: false, ignored: 'exclude', skipExamples: true },
      },
    });
  });

  it('combines a full function name with only the ignored tests', () =>
  {
    const result = parseTestCall(buildInput({ exact: true, ignored: true }, ['tests::slow']));
    expect(result).toEqual({
      success: true,
      value: { targetOption: null, filter: { nameFilter: 'tests::slow', exact: true, ignored: 'only' } },
    });
  });

  it.each([
    {
      title: 'a listing that stops after a failure',
      input: buildInput({ 'list': true, 'fail-fast': true }),
      message: 'bell test --list takes no --fail-fast. Listing runs no test.',
    },
    {
      title: 'an early stop for examples alone',
      input: buildInput({ 'doc': true, 'fail-fast': true }),
      message: 'bell test --doc takes no --fail-fast. The compiler runs examples together.',
    },
    {
      title: 'a blank exclusion among other filters',
      input: buildInput({ skip: ['slow', '  '] }),
      message: '--skip needs a nonempty test name or part of one.',
    },
    {
      title: 'an exclusion for examples',
      input: buildInput({ doc: true, skip: ['slow'] }),
      message: 'bell test --doc takes no --skip. Only test functions can be excluded by name.',
    },
    {
      title: 'an option for the test program',
      input: buildInput({}, ['--nocapture']),
      message:
        'bell passes nothing on to the test program, but got: --nocapture. `--include-ignored` is an option of bell test itself, which stands before any `--`.',
    },
    {
      title: 'such an option behind a name',
      input: buildInput({}, ['volume', '-q']),
      message:
        'bell passes nothing on to the test program, but got: -q. `--include-ignored` is an option of bell test itself, which stands before any `--`.',
    },
    {
      title: 'a report of a listing',
      input: buildInput({ list: true, junit: 'tests.xml' }),
      message: 'Choose either --list or --junit. Only a run writes a report.',
    },
    {
      title: 'an empty file name',
      input: buildInput({ junit: '' }),
      message: '--junit needs the path of a file.',
    },
    {
      title: 'replacement without a file',
      input: buildInput({ overwrite: true }),
      message: 'Only --junit writes a file, so --overwrite needs --junit.',
    },
    {
      title: 'several targets',
      input: buildInput({ lib: true, bin: 'serve', test: 'volume' }),
      message: 'bell test takes one of --lib, --doc, --bin, and --test, but got: --lib and --bin and --test.',
    },
    {
      title: 'the library and the examples together',
      input: buildInput({ lib: true, doc: true }),
      message: 'bell test takes one of --lib, --doc, --bin, and --test, but got: --lib and --doc.',
    },
    {
      title: 'a request to run ignored examples',
      input: buildInput({ 'doc': true, 'include-ignored': true }),
      message: 'bell test --doc takes no --include-ignored. An example marked ignore always stays out.',
    },
    {
      title: 'an exit status for a list in which no test runs',
      input: buildInput({ 'list': true, 'fail-on-empty': true }),
      message: 'bell test --list takes no --fail-on-empty. Listing runs no test.',
    },
    {
      title: 'an exact match without a name',
      input: buildInput({ exact: true }),
      message: 'bell test --exact needs the full name of a test function.',
    },
    {
      title: 'two choices for ignored tests',
      input: buildInput({ 'ignored': true, 'include-ignored': true }),
      message: 'Choose either --ignored or --include-ignored for bell test.',
    },
    {
      title: 'an exact example name',
      input: buildInput({ doc: true, exact: true }, ['volume']),
      message: 'bell test --doc takes no --exact. Only test functions can match a full name.',
    },
    {
      title: 'only ignored examples',
      input: buildInput({ doc: true, ignored: true }),
      message: 'bell test --doc takes no --ignored. An example marked ignore always stays out.',
    },
    {
      title: 'several names',
      input: buildInput({}, ['one', 'two']),
      message: 'bell test takes one name, but got: one two.',
    },
    { title: 'an empty name', input: buildInput({}, [' ']), message: 'The name of the tests to run is empty.' },
  ])('refuses $title', ({ input, message }) =>
  {
    expect(getSpecError(parseTestCall(input))).toEqual({
      code: 'invalid-request',
      message: message,
      fix:
        'Call the command as its usage shows: bell test [--release] [--jobs <workers>] [--shard <index/count>] [--lib | --doc | --no-doc | --bin <program> | --test <file>] [--include-ignored | --ignored] [--list | --fail-on-empty] [--fail-fast] [--junit <file> [--overwrite]] [--skip <filter>]... [--exact] [<name>]. Run bell test --help for what it does.',
    });
  });
});

const buildProject = (params: {
  rootFilePath: string;
  internalCrateNames: string[];
  programNames: string[];
}): ProofProject =>
{
  const manifest = buildSpecCrateManifest({ name: 'acme__app', root: params.rootFilePath });
  const built = buildProofProject({
    root: {
      ...buildSpecManifestCrate(manifest, '/app'),
      internalCrates: { found: params.internalCrateNames.map((name) => buildSpecInternalCrate(name)), faults: [] },
    },
    programs: { found: params.programNames.map((name) => buildSpecProgram(name)), faults: [] },
    dependencies: [],
  });

  if (built.kind !== 'built')
  {
    throw new Error(`The project has the fault ${built.kind}.`);
  }

  return built.project;
};

describe('chooseTestTarget', () =>
{
  const choose = (params: {
    targetOption: TargetOption;
    rootFilePath?: string;
    internalCrateNames?: string[];
    programNames?: string[];
    testFileNames?: string[];
  }): BellResult<TestTarget | null> =>
  {
    const testFiles: PackageTestFiles = {
      found: (params.testFileNames ?? []).map((name) => testFileNameSchema.parse(name)),
      faults: [],
    };

    return chooseTestTarget({
      input: buildInput({}),
      targetOption: params.targetOption,
      project: buildProject({
        rootFilePath: params.rootFilePath ?? 'src/lib.rt',
        internalCrateNames: params.internalCrateNames ?? [],
        programNames: params.programNames ?? [],
      }),
      testFiles: testFiles,
    });
  };

  it.each<{ title: string; params: Parameters<typeof choose>[0]; expected: unknown; }>([
    { title: 'every target', params: { targetOption: null }, expected: null },
    { title: 'the library', params: { targetOption: { name: '--lib' } }, expected: { kind: 'library' } },
    { title: 'the docs', params: { targetOption: { name: '--doc' } }, expected: { kind: 'documentation' } },
    {
      title: 'the internal crates of a program as its library',
      params: {
        targetOption: { name: '--lib' },
        rootFilePath: 'src/main.rt',
        internalCrateNames: ['acme__app___codec'],
      },
      expected: { kind: 'library' },
    },
    {
      title: 'the examples in the docs of the internal crates of a program',
      params: {
        targetOption: { name: '--doc' },
        rootFilePath: 'src/main.rt',
        internalCrateNames: ['acme__app___codec'],
      },
      expected: { kind: 'documentation' },
    },
    {
      title: 'a program below bins/',
      params: { targetOption: { name: '--bin', text: 'serve' }, programNames: ['serve'] },
      expected: { kind: 'program', name: 'serve' },
    },
    {
      title: 'the program of the root file',
      params: { targetOption: { name: '--bin', text: 'app' }, rootFilePath: 'src/main.rt' },
      expected: { kind: 'program', name: 'app' },
    },
    {
      title: 'a test file',
      params: { targetOption: { name: '--test', text: 'volume' }, testFileNames: ['volume'] },
      expected: { kind: 'test-file', name: 'volume' },
    },
  ])('chooses $title', ({ params, expected }) =>
  {
    expect(choose(params)).toEqual({ success: true, value: expected });
  });

  it.each<{ title: string; params: Parameters<typeof choose>[0]; message: string; fix: string; }>([
    {
      title: 'the examples of a program',
      params: { targetOption: { name: '--doc' }, rootFilePath: 'src/main.rt' },
      message: '@acme/app is a program, so it has no library to test.',
      fix: 'Run `bell test --bin app` for the tests of the program, or leave out `--doc` to run every test.',
    },
    {
      title: 'the library of a program',
      params: { targetOption: { name: '--lib' }, rootFilePath: 'src/main.rt' },
      message: '@acme/app is a program, so it has no library to test.',
      fix: 'Run `bell test --bin app` for the tests of the program, or leave out `--lib` to run every test.',
    },
    {
      title: 'a program of a library without one',
      params: { targetOption: { name: '--bin', text: 'serve' } },
      message: '@acme/app is a library without a program, so there is no program "serve" to test.',
      fix: 'Run `bell test --lib` for the tests of the library, or leave out `--bin` to run every test.',
    },
    {
      title: 'a mistyped program',
      params: { targetOption: { name: '--bin', text: 'serv' }, programNames: ['migrate', 'serve'] },
      message: '@acme/app has no program "serv". It has migrate, serve.',
      fix: 'Run `bell test --bin serve`, the closest name.',
    },
    {
      title: 'a program of another name',
      params: { targetOption: { name: '--bin', text: 'x' }, programNames: ['migrate', 'serve'] },
      message: '@acme/app has no program "x". It has migrate, serve.',
      fix: 'Name one of them, such as `bell test --bin migrate`.',
    },
    {
      title: 'a test file named with its ending',
      params: { targetOption: { name: '--test', text: 'volume.rt' }, testFileNames: ['shapes', 'volume'] },
      message: 'The project has no test file "volume.rt". It has shapes, volume.',
      fix: 'Run `bell test --test volume`, the closest name.',
    },
    {
      title: 'a path in place of a test file',
      params: { targetOption: { name: '--test', text: '../../etc/passwd' } },
      message: 'The project has no test file "../../etc/passwd". It has no file of tests in tests/.',
      fix: 'Write one, such as tests/volume.rt for `bell test --test volume`, or leave out `--test` to run every test.',
    },
  ])('refuses $title', ({ params, message, fix }) =>
  {
    expect(getSpecError(choose(params))).toEqual({ code: 'invalid-request', message: message, fix: fix });
  });
});
