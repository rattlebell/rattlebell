import type { CommandGroup, CommandOptions } from '@rattlebell/contract/commands';

import { buildCommandOptionRows, commandGroupTitles, globalCommandOptions } from '@rattlebell/contract/commands';

import type { CommandEntry } from '../command.ts';
import type { Block, OutputReader, Span } from './blocks.ts';

import { findMachineForm, isShortAlias, listCommandNames } from '../command.ts';
import { PROGRAM_NAME } from '../lib/program-name.ts';
import { buildNote, PROGRAM_CALL_START, toStepCommand } from './blocks.ts';

export const GENERAL_USAGE = `${PROGRAM_CALL_START}<command> [options]`;

const buildOptionRows = (options: CommandOptions): string[][] =>
{
  return buildCommandOptionRows(options).map((row) => [row.flag, row.description]);
};

const environmentTable: Block = {
  kind: 'table',
  header: null,
  rows: [
    ['RATTLEBELL_TOKEN', 'A token that stands before the stored login, for a run in CI.'],
    [
      'RATTLEBELL_READ_TOKEN',
      'A token that stands before RATTLEBELL_TOKEN and the stored login for reading private packages.',
    ],
    ['RATTLEBELL_REGISTRY', 'The registry, when --registry is left out.'],
    ['RATTLEBELL_HOME', 'The folder of the store, the toolchains, and the credentials, by default ~/.rattlebell.'],
    ['RATTLEBELL_BIN_DIR', 'The folder of the commands bell add -g keeps, by default ~/.local/bin.'],
    ['RATTLEBELL_OFFLINE', 'Set to 1 to send no request, as with --offline.'],
    ['RATTLEBELL_PLAIN', 'Set to 1 for plain lines on a terminal, as with --plain.'],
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

type CommandHelpParams = {
  entry: CommandEntry;
  // The commands of the run, among them the machine form of the entry where it has one.
  commandEntries: CommandEntry[];
  reader: OutputReader;
};

const buildUsageBlocks = (params: CommandHelpParams): Block[] =>
{
  const machineForm = findMachineForm(params.entry, params.commandEntries);
  const machineFormLines: Span[][] = machineForm === null ? [] : [[
    { role: 'aside', text: 'Also: ' },
    { role: 'command', words: machineForm.name },
    { role: 'aside', text: formatPurpose(machineForm.description.summary) },
  ]];

  if (params.reader.form === 'plain')
  {
    const usageLines = [
      `Usage: ${params.entry.description.usage}`,
      ...(params.entry.description.alias === null
        ? []
        : [`Alias: ${PROGRAM_CALL_START}${params.entry.description.alias}`]),
    ];

    return [buildNote(...usageLines, ...machineFormLines, '', params.entry.description.summary)];
  }

  const aliasLines: Span[][] = params.entry.description.alias === null ? [] : [[
    { role: 'aside', text: isShortAlias(params.entry.description.alias) ? 'Short for it: ' : 'Another name: ' },
    { role: 'command', words: params.entry.description.alias },
  ]];

  return [
    buildNote([{ role: 'command', words: toStepCommand(params.entry.description.usage) }]),
    buildNote(params.entry.description.summary),
    ...[...aliasLines, ...machineFormLines].map((line) => buildNote(line)),
  ];
};

export const buildCommandHelpBlocks = (params: CommandHelpParams): Block[] =>
{
  const usageBlocks = buildUsageBlocks(params);
  const rows = buildOptionRows(params.entry.description.options);

  return rows.length === 0
    ? usageBlocks
    : [...usageBlocks, { kind: 'section', title: 'Options', body: [{ kind: 'table', header: null, rows: rows }] }];
};
