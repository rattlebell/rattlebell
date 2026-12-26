import type { CommandGroup, CommandOptions } from '@rattlebell/contract/commands';

import { buildCommandOptionRows, commandGroupTitles, globalCommandOptions } from '@rattlebell/contract/commands';

import type { CommandEntry } from '../command.ts';
import type { Block, OutputReader } from './blocks.ts';

import { listCommandNames } from '../command.ts';
import { PROGRAM_NAME } from '../lib/program-name.ts';
import { buildNote, PROGRAM_CALL_START } from './blocks.ts';

export const GENERAL_USAGE = `${PROGRAM_CALL_START}<command> [options]`;

const buildOptionTable = (options: CommandOptions): Block =>
{
  return {
    kind: 'table',
    header: null,
    rows: buildCommandOptionRows(options).map((row) => [row.flag, row.description]),
  };
};

const environmentTable: Block = {
  kind: 'table',
  header: null,
  rows: [
    ['RATTLEBELL_TOKEN', 'A token that stands before the stored login, for a run in CI.'],
    ['RATTLEBELL_REGISTRY', 'The registry, when --registry is left out.'],
    ['RATTLEBELL_HOME', 'The folder of the store, the toolchains, and the credentials, by default ~/.rattlebell.'],
    ['RATTLEBELL_ANIMATION', 'Set to off for plain lines on a terminal, in place of the animated line.'],
    ['RATTLEBELL_UPDATE_NOTICE', 'Set to off to stop the check for a newer bell and its notice.'],
  ],
};

const globalSections: Block[] = [
  { kind: 'section', title: 'Global options', body: [buildOptionTable(globalCommandOptions)] },
  { kind: 'section', title: 'Environment', body: [environmentTable] },
];

const COMMAND_GAP = '  ';

const buildCommandGroupTable = (commandEntries: CommandEntry[]): Block =>
{
  // Object.keys answers the keys of the literal, whose type is CommandGroup.
  const groups = Object.keys(commandGroupTitles) as CommandGroup[];

  return {
    kind: 'table',
    header: null,
    rows: groups.flatMap((group) =>
    {
      const names = commandEntries.filter((entry) => entry.description.group === group).map((entry) => entry.name);

      return names.length === 0 ? [] : [[commandGroupTitles[group], names.join(COMMAND_GAP)]];
    }),
  };
};

// The commands by their groups for a person, each with its summary for everyone else.
export const buildGeneralHelpBlocks = (params: {
  commandEntries: CommandEntry[];
  bellVersion: string;
  // Whether the person asked for all of it, the global options and the environment too.
  isWhole: boolean;
  reader: OutputReader;
}): Block[] =>
{
  if (params.reader.form === 'person')
  {
    return [
      buildNote(`${PROGRAM_NAME} ${params.bellVersion}`),
      buildCommandGroupTable(params.commandEntries),
      ...(params.isWhole ? globalSections : []),
      buildNote([{ role: 'command', words: 'help <command>' }, { role: 'aside', text: ' for the details' }]),
    ];
  }

  const commandTable: Block = {
    kind: 'table',
    header: null,
    rows: params.commandEntries.map((entry) => [listCommandNames(entry).join(', '), entry.description.summary]),
  };

  return [
    buildNote(`Usage: ${GENERAL_USAGE}`),
    { kind: 'section', title: 'Commands', body: [commandTable] },
    ...globalSections,
  ];
};

const buildUsageBlocks = (entry: CommandEntry, reader: OutputReader): Block[] =>
{
  const { alias, summary, usage } = entry.description;

  if (reader.form === 'plain')
  {
    const usageLines = [`Usage: ${usage}`, ...(alias === null ? [] : [`Alias: ${PROGRAM_CALL_START}${alias}`])];

    return [buildNote(...usageLines, '', summary)];
  }

  const aliasBlocks = alias === null
    ? []
    : [buildNote([{ role: 'aside', text: 'Short for it: ' }, { role: 'command', words: alias }])];

  return [
    buildNote([{ role: 'command', words: usage.slice(PROGRAM_CALL_START.length) }]),
    buildNote(summary),
    ...aliasBlocks,
  ];
};

export const buildCommandHelpBlocks = (entry: CommandEntry, reader: OutputReader): Block[] =>
{
  const usageBlocks = buildUsageBlocks(entry, reader);
  const options = entry.description.options;

  return Object.keys(options).length === 0
    ? usageBlocks
    : [...usageBlocks, { kind: 'section', title: 'Options', body: [buildOptionTable(options)] }];
};
