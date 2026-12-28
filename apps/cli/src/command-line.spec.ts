import { describe, expect, it } from 'vitest';

import type { CommandDescription } from '@rattlebell/contract/commands';

import type { CommandLine } from './command-line.ts';
import type { CommandEntry } from './command.ts';

import { parseCommandArguments, readCommandLine } from './command-line.ts';
import { toCommandEntry } from './command.ts';
import { commands } from './commands/index.ts';
import { getSpecValue } from './testing/bell-result.ts';

const launchDescription = {
  group: 'packages',
  alias: 'l',
  summary: 'Launch a program of a package.',
  usage: 'bell launch [--bin <program>] [--yes] <name> [<argument>...]',
  options: {
    bin: { type: 'string', default: null, valueName: 'program', description: 'The program.' },
    yes: { type: 'boolean', default: false, description: 'Ask nothing.' },
  },
  allowPositionals: true,
  programArgumentsStart: 'first-argument',
  guide: { title: 'Launching', slug: 'launching' },
  note: null,
} as const satisfies CommandDescription;

const buildSpecEntry = (name: string, description: CommandDescription): CommandEntry =>
{
  return toCommandEntry({
    name: name,
    description: description,
    implementation: { run: () => Promise.resolve({ success: true, value: null }), blocks: () => [] },
  });
};

const specEntries = [
  buildSpecEntry('launch', launchDescription),
  buildSpecEntry('team launch', { ...launchDescription, alias: null }),
  buildSpecEntry('play', { ...launchDescription, alias: null, programArgumentsStart: 'first-argument-or-separator' }),
];

// The commands of bell with one that hands a program everything behind its first argument.
const entriesWithLaunch = [...commands, buildSpecEntry('launch', launchDescription)];

const noGlobals: CommandLine['globals'] = {
  json: false,
  verbose: false,
  help: false,
  version: false,
  offline: null,
};

const parseSpecLine = (
  argv: string[],
  commandEntries: CommandEntry[] = specEntries,
): ReturnType<typeof parseCommandArguments> =>
{
  const line = readCommandLine(argv, commandEntries);

  if (line.entry === null)
  {
    throw new Error(`No command of the spec stands in ${argv.join(' ')}.`);
  }

  return parseCommandArguments(line.entry, line);
};

describe('readCommandLine', () =>
{
  it.each([
    { argv: ['launch', 'ratwc', '--help'], own: ['launch', 'ratwc'], program: ['--help'], globals: {} },
    {
      argv: ['launch', 'ratwc', '--json', '--', 'a'],
      own: ['launch', 'ratwc'],
      program: ['--json', '--', 'a'],
      globals: {},
    },
    {
      argv: ['launch', '--json', '--bin', 'serve', '@acme/http@1.2.0', '--port', '80'],
      own: ['launch', '--json', '--bin', 'serve', '@acme/http@1.2.0'],
      program: ['--port', '80'],
      globals: { json: true },
    },
    {
      argv: ['launch', '--registry', 'https://r.test', 'ratwc', '--verbose'],
      own: ['launch', '--registry', 'https://r.test', 'ratwc'],
      program: ['--verbose'],
      globals: {},
    },
    {
      argv: ['--json', 'launch', 'ratwc', '--version'],
      own: ['--json', 'launch', 'ratwc'],
      program: ['--version'],
      globals: { json: true },
    },
    {
      argv: ['launch', '--', 'ratwc', '--json'],
      own: ['launch', '--', 'ratwc'],
      program: ['--json'],
      globals: {},
    },
    { argv: ['l', 'ratwc', '--yes'], own: ['l', 'ratwc'], program: ['--yes'], globals: {} },
    {
      argv: ['team', 'launch', 'ratwc', '--json'],
      own: ['team', 'launch', 'ratwc'],
      program: ['--json'],
      globals: {},
    },
    {
      argv: ['help', 'launch', 'ratwc', '--json'],
      own: ['help', 'launch', 'ratwc'],
      program: ['--json'],
      globals: { help: true },
    },
    {
      argv: ['help', 'launch', '--json'],
      own: ['help', 'launch', '--json'],
      program: [],
      globals: { help: true, json: true },
    },
    { argv: ['launch', '--help'], own: ['launch', '--help'], program: [], globals: { help: true } },
    { argv: ['launch', '--help', 'ratwc'], own: ['launch', '--help', 'ratwc'], program: [], globals: { help: true } },
    { argv: ['launch'], own: ['launch'], program: [], globals: {} },
    { argv: ['play', '--json', '--', '--help'], own: ['play', '--json'], program: ['--help'], globals: { json: true } },
    { argv: ['play', '--', 'serve', '--', 'a'], own: ['play'], program: ['serve', '--', 'a'], globals: {} },
    { argv: ['play', 'serve', '--json', 'a'], own: ['play', 'serve'], program: ['--json', 'a'], globals: {} },
    { argv: ['play', 'serve', '--', 'a'], own: ['play', 'serve'], program: ['--', 'a'], globals: {} },
    {
      argv: ['play', '--bin', 'serve', '--', 'a'],
      own: ['play', '--bin', 'serve'],
      program: ['a'],
      globals: {},
    },
    {
      argv: ['help', 'play', 'serve', '--json'],
      own: ['help', 'play', 'serve'],
      program: ['--json'],
      globals: { help: true },
    },
    {
      argv: ['--offline', 'launch', 'ratwc', '--no-offline'],
      own: ['--offline', 'launch', 'ratwc'],
      program: ['--no-offline'],
      globals: { offline: true },
    },
    {
      argv: ['play', '--no-offline', '--', '--offline'],
      own: ['play', '--no-offline'],
      program: ['--offline'],
      globals: { offline: false },
    },
    { argv: ['play', '--'], own: ['play'], program: [], globals: {} },
    { argv: ['play'], own: ['play'], program: [], globals: {} },
  ])('cuts $argv where the arguments of the program start', (testCase) =>
  {
    const line = readCommandLine(testCase.argv, specEntries);

    expect(line.ownArguments).toEqual(testCase.own);
    expect(line.programArguments).toEqual(testCase.program);
    expect(line.globals).toEqual({ ...noGlobals, ...testCase.globals });
  });

  it('names no command for a line without one and for an unknown one, whose words it keeps', () =>
  {
    expect(readCommandLine(['--json'], specEntries)).toMatchObject({ entry: null, commandWords: [] });
    expect(readCommandLine(['team', 'wave', 'ada'], specEntries)).toMatchObject({
      entry: null,
      commandWords: ['team', 'wave'],
    });
  });

  it.each([
    { argv: ['add', '-g', 'x'], name: 'add -g' },
    { argv: ['-g', 'add', 'x'], name: 'add -g' },
    { argv: ['--global', 'add', 'x'], name: 'add -g' },
    { argv: ['add', 'x', '--global'], name: 'add -g' },
    { argv: ['install', '-g', 'x'], name: 'add -g' },
    { argv: ['i', '-g', 'x'], name: 'add -g' },
    { argv: ['help', 'add', '-g'], name: 'add -g' },
    { argv: ['help', 'install', '-g'], name: 'add -g' },
    { argv: ['ls', '-g'], name: 'ls -g' },
    { argv: ['update', '-g'], name: 'update -g' },
    { argv: ['remove', 'x', '-g'], name: 'remove -g' },
    { argv: ['add', 'x'], name: 'add' },
    { argv: ['add', '--', '-g'], name: 'add' },
    { argv: ['build', '-g'], name: 'build' },
    { argv: ['toolchain', 'install', '-g'], name: 'toolchain install' },
    { argv: ['run', '--', '-g'], name: 'run' },
    { argv: ['launch', 'some', '-g'], name: 'launch' },
  ])('leads $argv to $name', (testCase) =>
  {
    expect(readCommandLine(testCase.argv, entriesWithLaunch).entry?.name).toBe(testCase.name);
  });
});

describe('parseCommandArguments', () =>
{
  it('gives the command its options, and the package before the arguments of the program', () =>
  {
    const parsed = getSpecValue(parseSpecLine(['launch', '--bin', 'serve', 'ratwc', '--yes', '--', '--bin', 'a']));

    expect(parsed).toEqual({
      input: {
        options: { bin: 'serve', yes: false },
        positionals: ['ratwc'],
        programArguments: ['--yes', '--', '--bin', 'a'],
      },
      registry: null,
    });
  });

  it.each([
    { argv: ['play', 'serve', 'a'], positionals: ['serve'], programArguments: ['a'] },
    { argv: ['play', '--', 'serve', 'a'], positionals: [], programArguments: ['serve', 'a'] },
  ])('tells a name from an argument behind -- for $argv', (testCase) =>
  {
    expect(getSpecValue(parseSpecLine(testCase.argv)).input).toEqual({
      options: { bin: null, yes: false },
      positionals: testCase.positionals,
      programArguments: testCase.programArguments,
    });
  });

  it('takes what stands behind -- as positionals for a command that starts no program', () =>
  {
    expect(getSpecValue(parseSpecLine(['add', 'x', '--', 'y', '--unsafe'], entriesWithLaunch)).input).toMatchObject({
      positionals: ['x', 'y', '--unsafe'],
      programArguments: [],
    });
  });

  it('takes the package behind -- too', () =>
  {
    expect(getSpecValue(parseSpecLine(['launch', '--', 'ratwc', '--yes'])).input).toEqual({
      options: { bin: null, yes: false },
      positionals: ['ratwc'],
      programArguments: ['--yes'],
    });
  });

  it('gives no positional without an argument, and reads the registry', () =>
  {
    expect(getSpecValue(parseSpecLine(['l', '--registry', 'https://r.test']))).toEqual({
      input: { options: { bin: null, yes: false }, positionals: [], programArguments: [] },
      registry: 'https://r.test',
    });
  });

  it('refuses an unknown option in front of the package, and none behind it', () =>
  {
    expect(parseSpecLine(['launch', '--shout', 'ratwc'])).toMatchObject({
      success: false,
      error: { code: 'invalid-request', message: expect.stringContaining(`'--shout'`) as string },
    });
    expect(parseSpecLine(['launch', 'ratwc', '--shout'])).toMatchObject({ success: true });
  });

  it.each([
    { option: 'affected', values: ['>=1.0.0 <1.4.2', '>=2.0.0 <2.1.0'] },
    { option: 'aliases', values: ['CVE-2026-1', 'CVE-2026-2'] },
    { option: 'references', values: ['https://a.test/1', 'https://a.test/2'] },
  ])('refuses a second --$option, whose one value holds the whole list', ({ option, values }) =>
  {
    const optionWords = values.flatMap((value) => [`--${option}`, value]);

    expect(parseSpecLine(['advisory', 'change', 'RATTLEBELL-2026-0001', ...optionWords], entriesWithLaunch)).toEqual({
      success: false,
      error: {
        code: 'invalid-request',
        message: `The option --${option} stands more than once, although one holds the whole list.`,
        fix:
          `Write every value into one --${option}, and call the command as its usage shows: bell advisory change <id> [--summary <text>] [--affected <ranges>] [--severity <severity>] [--details <text>] [--aliases <ids>] [--references <urls>]. Run bell advisory change --help for how to separate the values.`,
      },
    });
  });

  it('takes the last value of an option that holds no list', () =>
  {
    const argv = ['advisory', 'change', 'RATTLEBELL-2026-0001', '--severity', 'low', '--severity', 'high'];

    expect(getSpecValue(parseSpecLine(argv, entriesWithLaunch)).input.options).toMatchObject({ severity: 'high' });
  });

  it.each([
    { argv: ['add', '-g', 'x'], positionals: ['x'] },
    { argv: ['-g', 'add', 'x'], positionals: ['x'] },
    { argv: ['add', 'x', '--global'], positionals: ['x'] },
    { argv: ['install', '-g', 'x'], positionals: ['x'] },
    { argv: ['i', '-g', 'x', 'y'], positionals: ['x', 'y'] },
    { argv: ['install', '-g'], positionals: [] },
  ])('gives add -g for $argv the options of its entry, the flag among them, and $positionals', (testCase) =>
  {
    expect(getSpecValue(parseSpecLine(testCase.argv, entriesWithLaunch)).input).toEqual({
      options: { 'global': true, 'allow-young': false, 'bin': null, 'yes': false },
      positionals: testCase.positionals,
      programArguments: [],
    });
  });

  it.each([
    { argv: ['launch', 'some', '-g'] },
    { argv: ['run', '--', '-g'] },
    { argv: ['run', 'some', '-g'] },
  ])('hands the flag to the program for $argv', (testCase) =>
  {
    expect(getSpecValue(parseSpecLine(testCase.argv, entriesWithLaunch)).input.programArguments).toEqual(['-g']);
  });

  it.each([
    { argv: ['add', '-g', '--unsafe', 'x'], option: '--unsafe', usage: 'bell add -g [--allow-young]' },
    { argv: ['build', '-g'], option: '-g', usage: 'bell build [--release]' },
    { argv: ['launch', '-g', 'some'], option: '-g', usage: 'bell launch [--bin' },
    { argv: ['run', '-g', 'some'], option: '-g', usage: 'bell run [--release]' },
  ])('refuses $option for $argv as an unknown option with the usage of its form', (testCase) =>
  {
    expect(parseSpecLine(testCase.argv, entriesWithLaunch)).toMatchObject({
      success: false,
      error: {
        code: 'invalid-request',
        message: expect.stringContaining(`Unknown option '${testCase.option}'`) as string,
        fix: expect.stringContaining(testCase.usage) as string,
      },
    });
  });
});
