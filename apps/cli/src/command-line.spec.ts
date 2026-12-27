import { describe, expect, it } from 'vitest';

import type { CommandDescription } from '@rattlebell/contract/commands';

import type { CommandLine } from './command-line.ts';
import type { CommandEntry } from './command.ts';

import { parseCommandArguments, readCommandLine } from './command-line.ts';
import { toCommandEntry } from './command.ts';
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
  buildSpecEntry('play', { ...launchDescription, alias: null, programArgumentsStart: 'separator' }),
];

const noGlobals: CommandLine['globals'] = { json: false, verbose: false, help: false, version: false };

const parseSpecLine = (argv: string[]): ReturnType<typeof parseCommandArguments> =>
{
  const line = readCommandLine(argv, specEntries);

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
});

describe('parseCommandArguments', () =>
{
  it('gives the command its options, and the package before the arguments of the program', () =>
  {
    const parsed = getSpecValue(parseSpecLine(['launch', '--bin', 'serve', 'ratwc', '--yes', '--', '--bin', 'a']));

    expect(parsed).toEqual({
      input: { options: { bin: 'serve', yes: false }, positionals: ['ratwc', '--yes', '--', '--bin', 'a'] },
      registry: null,
    });
  });

  it('takes the package behind -- too', () =>
  {
    expect(getSpecValue(parseSpecLine(['launch', '--', 'ratwc', '--yes'])).input).toEqual({
      options: { bin: null, yes: false },
      positionals: ['ratwc', '--yes'],
    });
  });

  it('gives no positional without an argument, and reads the registry', () =>
  {
    expect(getSpecValue(parseSpecLine(['l', '--registry', 'https://r.test']))).toEqual({
      input: { options: { bin: null, yes: false }, positionals: [] },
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
});
