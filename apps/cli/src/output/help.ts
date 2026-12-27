import type { CommandGroup, CommandOptions } from '@rattlebell/contract/commands';

import {
  buildCommandOptionRows,
  commandCatalogue,
  commandGroupTitles,
  globalCommandOptions,
  machineFormFlag,
} from '@rattlebell/contract/commands';

import type { CommandEntry } from '../command.ts';
import type { Block, OutputReader, Span } from './blocks.ts';

import { findMachineForm, isMachineForm, isShortAlias, listCommandNames } from '../command.ts';
import { PROGRAM_NAME } from '../lib/program-name.ts';
import { buildNote, PROGRAM_CALL_START } from './blocks.ts';

export const GENERAL_USAGE = `${PROGRAM_CALL_START}<command> [options]`;

const buildOptionRows = (options: CommandOptions): string[][] =>
{
  return buildCommandOptionRows(options).map((row) => [row.flag, row.description]);
};

const machineFormRow = [
  `-${machineFormFlag.short}, --${machineFormFlag.name}`,
  'Work on the commands of your user, not on the project.',
];

const catalogueCommands = Object.entries(commandCatalogue).map(([name, description]) =>
{
  return { name: name, description: description };
});

const environmentTable: Block = {
  kind: 'table',
  header: null,
  rows: [
    ['RATTLEBELL_TOKEN', 'A token that stands before the stored login, for a run in CI.'],
    ['RATTLEBELL_REGISTRY', 'The registry, when --registry is left out.'],
    ['RATTLEBELL_HOME', 'The folder of the store, the toolchains, and the credentials, by default ~/.rattlebell.'],
    ['RATTLEBELL_BIN_DIR', 'The folder of the commands bell add -g keeps, by default ~/.local/bin.'],
    ['RATTLEBELL_ANIMATION', 'Set to off for plain lines on a terminal, in place of the animated line.'],
    ['RATTLEBELL_UPDATE_NOTICE', 'Set to off to stop the check for a newer bell and its notice.'],
  ],
};

const globalSections: Block[] = [
  {
    kind: 'section',
    title: 'Global options',
    body: [{ kind: 'table', header: null, rows: buildOptionRows(globalCommandOptions) }],
  },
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

// A summary starts with its verb in the imperative, so it reads on behind a comma as what the command is for.
const formatPurpose = (summary: string): string =>
{
  return `, to ${summary.charAt(0).toLowerCase()}${summary.slice(1)}`;
};

const buildUsageBlocks = (entry: CommandEntry, reader: OutputReader): Block[] =>
{
  const { alias, summary, usage } = entry.description;
  const machineForm = findMachineForm(entry, catalogueCommands);
  const machineFormLines: Span[][] = machineForm === null ? [] : [[
    { role: 'aside', text: 'Also: ' },
    { role: 'command', words: machineForm.name },
    { role: 'aside', text: formatPurpose(machineForm.description.summary) },
  ]];

  if (reader.form === 'plain')
  {
    const usageLines = [`Usage: ${usage}`, ...(alias === null ? [] : [`Alias: ${PROGRAM_CALL_START}${alias}`])];

    return [buildNote(...usageLines, ...machineFormLines, '', summary)];
  }

  const aliasLines: Span[][] = alias === null ? [] : [[
    { role: 'aside', text: isShortAlias(alias) ? 'Short for it: ' : 'Another name: ' },
    { role: 'command', words: alias },
  ]];

  return [
    buildNote([{ role: 'command', words: usage.slice(PROGRAM_CALL_START.length) }]),
    buildNote(summary),
    ...[...aliasLines, ...machineFormLines].map((line) => buildNote(line)),
  ];
};

export const buildCommandHelpBlocks = (entry: CommandEntry, reader: OutputReader): Block[] =>
{
  const usageBlocks = buildUsageBlocks(entry, reader);
  const optionRows = buildOptionRows(entry.description.options);
  const rows = isMachineForm(entry) ? [machineFormRow, ...optionRows] : optionRows;

  return rows.length === 0
    ? usageBlocks
    : [...usageBlocks, { kind: 'section', title: 'Options', body: [{ kind: 'table', header: null, rows: rows }] }];
};
