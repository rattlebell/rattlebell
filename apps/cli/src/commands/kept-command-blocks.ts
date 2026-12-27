import type { BellError } from '@rattlebell/contract/errors';
import type { ProgramName } from '@rattlebell/contract/names';

import type { KeptCommand } from '../lib/kept-programs.ts';
import type { Block, RichText } from '../output/blocks.ts';

import { buildNote, buildStatus, parseAsideProse, parseProse } from '../output/blocks.ts';
import { formatProofState } from './published-program.ts';

export const listCommandCells = (command: KeptCommand): RichText[] =>
{
  return [command.name, formatProofState(command.origin), command.path];
};

export const buildCommandTable = (commands: KeptCommand[]): Block =>
{
  return { kind: 'table', header: null, rows: commands.map(listCommandCells) };
};

// The lines on the commands a change took away.
export const listRemovedLines = (names: ProgramName[]): string[] =>
{
  return names.length === 0 ? [] : [`Removed ${names.join(', ')}`];
};

// One package that failed beside others that did not.
export const buildFailedPackageBlock = (title: string, error: BellError): Block =>
{
  return buildStatus({
    state: 'broken',
    title: title,
    lines: [parseProse(error.message)],
    body: [buildNote(parseAsideProse(error.fix))],
  });
};

export const nothingKeptBlock: Block = buildNote(
  parseProse('No programs are kept. `bell add -g <name>` keeps those of a package'),
);
