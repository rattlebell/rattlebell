import { parseArgs } from 'node:util';

import type { CommandOption } from '@rattlebell/contract/commands';
import type { BellError, BellResult } from '@rattlebell/contract/errors';

import { globalCommandOptions, machineFormOptions } from '@rattlebell/contract/commands';

import type { CommandEntry, ParsedCommandInput } from './command.ts';

import {
  buildInvalidArgumentsError,
  buildParseArgsOptions,
  findMachineForm,
  isMachineForm,
  listCommandNames,
} from './command.ts';
import { parseRegistryUrl } from './lib/registry-url.ts';

export type CommandLine = {
  globals: {
    json: boolean;
    verbose: boolean;
    // By --help or by the word help before the command.
    help: boolean;
    version: boolean;
    // null where the line leaves it to the environment.
    offline: boolean | null;
    plain: boolean | null;
  };
  // The first two positionals, which hold the name of the command, of one word or two, without a leading help.
  commandWords: string[];
  // null for no command and for an unknown one.
  entry: CommandEntry | null;
  // Also kept for a suggestion when the command name is unknown.
  hasMachineFormFlag: boolean;
  // What bell reads for the name of the command and for options.
  ownArguments: string[];
  // What nothing reads an option of bell in. A command that starts no program takes it as further positionals.
  programArguments: string[];
};

type CommandArguments = {
  input: ParsedCommandInput;
  registry: string | null;
};

type SplitArguments = Pick<CommandLine, 'ownArguments' | 'programArguments'>;

// bell help <command> answers as bell <command> --help does.
const HELP_WORD = 'help';

const ARGUMENT_SEPARATOR = '--';

const globalParseArgsOptions = buildParseArgsOptions(globalCommandOptions);

const leadingParseArgsOptions = { ...globalParseArgsOptions, ...buildParseArgsOptions(machineFormOptions) };

const buildEntryParseArgsOptions = (entry: CommandEntry): ReturnType<typeof buildParseArgsOptions> =>
{
  return { ...buildParseArgsOptions(entry.description.options), ...globalParseArgsOptions };
};

// The words of the name that parseArgs answers as positionals, so without the flag of a machine form.
const countNameWords = (entry: CommandEntry): number =>
{
  const wordCount = entry.name.split(' ').length;

  return isMachineForm(entry) ? wordCount - 1 : wordCount;
};

const splitAtSeparator = (argv: string[]): SplitArguments =>
{
  const separatorIndex = argv.indexOf(ARGUMENT_SEPARATOR);

  return separatorIndex === -1
    ? { ownArguments: argv, programArguments: [] }
    : { ownArguments: argv.slice(0, separatorIndex), programArguments: argv.slice(separatorIndex + 1) };
};

// For a command that starts a program, whose description says where its arguments start.
const splitAtProgramArguments = (params: {
  argv: string[];
  entry: CommandEntry;
  hasHelpWord: boolean;
}): SplitArguments =>
{
  const { tokens } = parseArgs({
    args: params.argv,
    options: buildEntryParseArgsOptions(params.entry),
    allowPositionals: true,
    strict: false,
    tokens: true,
  });
  const leadingWordCount = countNameWords(params.entry) + (params.hasHelpWord ? 1 : 0);
  const firstArgumentIndex = tokens.filter((token) => token.kind === 'positional')[leadingWordCount]?.index
    ?? params.argv.length;
  const separatorIndex = tokens.find((token) => token.kind === 'option-terminator')?.index ?? params.argv.length;

  if (
    params.entry.description.programArgumentsStart === 'first-argument-or-separator'
    && separatorIndex < firstArgumentIndex
  )
  {
    return {
      ownArguments: params.argv.slice(0, separatorIndex),
      programArguments: params.argv.slice(separatorIndex + 1),
    };
  }

  return {
    ownArguments: params.argv.slice(0, firstArgumentIndex + 1),
    programArguments: params.argv.slice(firstArgumentIndex + 1),
  };
};

// Knows only the global options and the flag of a machine form, so it reads a line whose command is not known yet.
const readLeadingOptions = (
  ownArguments: string[],
): Pick<CommandLine, 'globals' | 'commandWords'> & { hasHelpWord: boolean; hasMachineFormFlag: boolean; } =>
{
  const parsed = parseArgs({
    args: ownArguments,
    options: leadingParseArgsOptions,
    allowPositionals: true,
    allowNegative: true,
    strict: false,
  });
  const hasHelpWord = parsed.positionals[0] === HELP_WORD;
  const commandWords = hasHelpWord ? parsed.positionals.slice(1) : parsed.positionals;
  const offline = parsed.values['offline'];
  const plain = parsed.values['plain'];

  return {
    globals: {
      json: parsed.values['json'] === true,
      verbose: parsed.values['verbose'] === true,
      help: parsed.values['help'] === true || hasHelpWord,
      version: parsed.values['version'] === true,
      offline: typeof offline === 'boolean' ? offline : null,
      plain: typeof plain === 'boolean' ? plain : null,
    },
    commandWords: commandWords.slice(0, 2),
    hasHelpWord: hasHelpWord,
    hasMachineFormFlag: parsed.values['global'] === true,
  };
};

// The command whose name or alias matches the most leading words, so bell toolchain install x runs toolchain install
// with x, and bell i runs install.
const findCommandEntry = (commandEntries: CommandEntry[], commandWords: string[]): CommandEntry | null =>
{
  const twoWordName = commandWords.join(' ');
  const twoWordEntry = commandEntries.find((candidate) => listCommandNames(candidate).includes(twoWordName));

  if (twoWordEntry !== undefined)
  {
    return twoWordEntry;
  }

  const firstWord = commandWords[0] ?? '';

  return commandEntries.find((candidate) => listCommandNames(candidate).includes(firstWord)) ?? null;
};

export const readCommandLine = (argv: string[], commandEntries: CommandEntry[]): CommandLine =>
{
  const separated = splitAtSeparator(argv);
  const { globals, commandWords, hasHelpWord, hasMachineFormFlag } = readLeadingOptions(separated.ownArguments);
  const entry = findCommandEntry(commandEntries, commandWords);

  if (entry !== null && entry.description.programArgumentsStart !== undefined)
  {
    const split = splitAtProgramArguments({ argv: argv, entry: entry, hasHelpWord: hasHelpWord });
    const leading = readLeadingOptions(split.ownArguments);

    return {
      // Read anew, because the first reading took the options of the program for global ones.
      globals: leading.globals,
      hasMachineFormFlag: leading.hasMachineFormFlag,
      commandWords: commandWords,
      entry: entry,
      ...split,
    };
  }

  // Without a machine form the entry stays, and its strict parse refuses the flag.
  const machineForm = entry !== null && hasMachineFormFlag ? findMachineForm(entry, commandEntries) : null;

  return {
    globals: globals,
    commandWords: commandWords,
    entry: machineForm ?? entry,
    hasMachineFormFlag: hasMachineFormFlag,
    ...separated,
  };
};

const isParseArgsError = (error: unknown): error is TypeError =>
{
  return error instanceof TypeError && 'code' in error && typeof error.code === 'string'
    && error.code.startsWith('ERR_PARSE_ARGS');
};

// The first reading allows unknown options until the command is known. Where there is none, no command will do
// the strict reading. Also check the registry value, which can have swallowed the name of the command.
export const findGlobalOptionsError = (ownArguments: string[]): BellError | null =>
{
  try
  {
    const parsed = parseArgs({
      args: ownArguments,
      options: globalParseArgsOptions,
      allowPositionals: true,
      allowNegative: true,
      strict: true,
    });
    const registry = parsed.values['registry'];

    if (typeof registry === 'string')
    {
      const url = parseRegistryUrl(registry);

      return url.success ? null : url.error;
    }

    return null;
  }
  catch (error)
  {
    if (!isParseArgsError(error))
    {
      throw error;
    }

    return { code: 'invalid-request', message: error.message, fix: 'Run `bell --help` for the global options.' };
  }
};

const isListOption = (option: CommandOption | undefined): boolean =>
{
  return option?.type === 'string' && option.holdsList === true;
};

const buildRepeatedListError = (entry: CommandEntry, optionName: string): BellError =>
{
  return {
    code: 'invalid-request',
    message: `The option --${optionName} stands more than once, although one holds the whole list.`,
    fix:
      `Write every value into one --${optionName}, and call the command as its usage shows: ${entry.description.usage}. Run bell ${entry.name} --help for how to separate the values.`,
  };
};

const parseOwnArguments = (
  entry: CommandEntry,
  ownArguments: string[],
): BellResult<ReturnType<typeof parseArgs>> =>
{
  try
  {
    const parsed = parseArgs({
      args: ownArguments,
      options: buildEntryParseArgsOptions(entry),
      allowPositionals: true,
      allowNegative: true,
      strict: true,
      tokens: true,
    });
    const optionNames = parsed.tokens.filter((token) => token.kind === 'option').map((token) => token.name);
    // For options that take one value parseArgs keeps only the last. Never silently replace a whole list.
    const repeatedList = optionNames.find((name, index) =>
    {
      return isListOption(entry.description.options[name]) && optionNames.indexOf(name) < index;
    });

    return repeatedList === undefined
      ? { success: true, value: parsed }
      : { success: false, error: buildRepeatedListError(entry, repeatedList) };
  }
  catch (error)
  {
    if (!isParseArgsError(error))
    {
      throw error;
    }

    return { success: false, error: buildInvalidArgumentsError(entry, error.message) };
  }
};

export const parseCommandArguments = (entry: CommandEntry, line: CommandLine): BellResult<CommandArguments> =>
{
  const parsed = parseOwnArguments(entry, line.ownArguments);

  if (!parsed.success)
  {
    return parsed;
  }

  // The first positionals are the words the command was called by, its name or its alias, which by the rule of an
  // alias in the catalogue has as many words as the name.
  const ownPositionals = parsed.value.positionals.slice(countNameWords(entry));

  const startsProgram = entry.description.programArgumentsStart !== undefined;
  const positionals = startsProgram ? ownPositionals : [...ownPositionals, ...line.programArguments];

  if (!entry.description.allowPositionals && positionals.length > 0)
  {
    return {
      success: false,
      error: buildInvalidArgumentsError(
        entry,
        `bell ${entry.name} takes no arguments, but got: ${positionals.join(' ')}.`,
      ),
    };
  }

  const values = parsed.value.values;
  const options = Object.fromEntries(
    Object.keys(entry.description.options).map((name): [string, ParsedCommandInput['options'][string]] =>
    {
      const value = values[name];

      if (Array.isArray(value) && value.every((word) => typeof word === 'string'))
      {
        return [name, value];
      }

      return [name, typeof value === 'string' || typeof value === 'boolean' ? value : null];
    }),
  );
  const registry = values['registry'];

  return {
    success: true,
    value: {
      input: {
        options: options,
        positionals: positionals,
        programArguments: startsProgram ? line.programArguments : [],
      },
      registry: typeof registry === 'string' ? registry : null,
    },
  };
};
