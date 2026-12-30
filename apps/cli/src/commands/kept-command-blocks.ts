import type { BellError } from '@rattlebell/contract/errors';
import type { PackageName, ProgramName } from '@rattlebell/contract/names';

import { formatPackageDisplayName } from '@rattlebell/contract/names';

import type { KeptCommand } from '../lib/kept-programs.ts';
import type { Block, RichText } from '../output/blocks.ts';

import type { LocalBuild } from './keep-programs.ts';

import { listOptionWords, quotePosixShellText } from '../lib/shell-arguments.ts';
import { buildNext, buildNote, buildStatus, parseAsideProse, parseProse } from '../output/blocks.ts';
import { formatProofState } from './published-program.ts';

export const listCommandCells = (command: Pick<KeptCommand, 'name' | 'origin' | 'path'>): RichText[] =>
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

export const buildFolderNotOnPathBlock = (folderPath: string): Block =>
{
  return buildStatus({
    state: 'attention',
    title: `${folderPath} is not in your PATH. Add this line to the startup file of your shell`,
    body: [buildNote([{ role: 'input', text: `export PATH=${quotePosixShellText(folderPath)}:"$PATH"` }])],
  });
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

// The update of the packages it would change, so one the call did not name is in no suggested call.
export const listUpdateSteps = (updates: (LocalBuild & { name: PackageName; })[]): Block[] =>
{
  if (updates.length === 0)
  {
    return [];
  }

  // One folder applies to every build of the run. A package that only needs a link has none.
  const compiler = updates.find((update) => update.compilerFolderPath !== undefined)?.compilerFolderPath ?? null;
  const names = updates.map((update) => formatPackageDisplayName(update.name));
  const command = ['update -g', ...listOptionWords({ compiler: compiler }), ...names].join(' ');

  return [buildNext({ command: command, text: null })];
};

export const nothingKeptBlock: Block = buildNote(
  parseProse('No programs are kept. `bell add -g <name>` keeps those of a package'),
);
