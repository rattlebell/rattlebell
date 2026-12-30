import type { IBufferCell, IBufferLine } from '@xterm/headless';

// Node.js finds no named export in the bundle of xterm, which is CommonJS.
import xtermHeadless from '@xterm/headless';

import type { CommandOutcome, CommandOutput } from '../command.ts';
import type { TerminalColor } from '../terminal/colors.ts';
import type { TerminalOutput, TerminalScreen } from '../terminal/index.ts';

import { joinNeighbors } from '../lib/join-neighbors.ts';
import { terminalColors } from '../terminal/colors.ts';

// Of a command that ended well and took no saved answer.
export const buildSpecOutcome = (output: Partial<CommandOutput>): CommandOutcome =>
{
  return {
    success: true,
    value: { result: null, blocks: () => [], exitStatus: 0, annotations: () => [], ...output },
    offlineAge: null,
  };
};

export type RecordedTerminalOutput = {
  output: TerminalOutput;
  // Each text written to the stream, in order.
  stdout: string[];
  stderr: string[];
};

export const buildRecordedTerminalOutput = (): RecordedTerminalOutput =>
{
  const stdout: string[] = [];
  const stderr: string[] = [];

  return {
    output: {
      writeStdout: (text) =>
      {
        stdout.push(text);
      },
      writeStderr: (text) =>
      {
        stderr.push(text);
      },
    },
    stdout: stdout,
    stderr: stderr,
  };
};

// Neighboring cells of one color.
export type ScreenRun = {
  // The column of its first cell, from 0.
  column: number;
  // One position per cell, so a blank stands behind a glyph two cells wide.
  text: string;
  // null for the color of the text of the terminal.
  color: TerminalColor | null;
};

export type ScreenRow = ScreenRun[];

export type HeadlessTerminalOutput = {
  output: TerminalOutput;
  screen: TerminalScreen;
  // The rows a terminal shows after all that was written, scrolled rows included, without the empty rows at the end.
  readScreen: () => Promise<ScreenRow[]>;
  // The text of those rows, a glyph two cells wide without the blank behind it.
  readScreenRows: () => Promise<string[]>;
};

const HEADLESS_TERMINAL_ROW_COUNT = 24;

// The index of each color in the palette of a terminal, as the escape sequences of styleText set it.
const colorPaletteIndexes: Record<TerminalColor, number> = {
  red: 1,
  green: 2,
  yellow: 3,
  magenta: 5,
  gray: 8,
  redBright: 9,
  greenBright: 10,
  yellowBright: 11,
  magentaBright: 13,
  cyanBright: 14,
  whiteBright: 15,
};

const readCellColor = (cell: IBufferCell): TerminalColor | null =>
{
  if (cell.isFgDefault())
  {
    return null;
  }

  const color = terminalColors.find((name) => cell.isFgPalette() && colorPaletteIndexes[name] === cell.getFgColor());

  if (color === undefined)
  {
    throw new Error(`The screen shows the color ${cell.getFgColor()}, which TerminalColor does not name.`);
  }

  return color;
};

const readRow = (line: IBufferLine): ScreenRow =>
{
  const cells = Array.from({ length: line.length }, (_, column) => line.getCell(column))
    .filter((cell) => cell !== undefined);
  const writtenCells = cells.slice(0, cells.findLastIndex((cell) => cell.getChars() !== '') + 1);
  const cellRuns = writtenCells.map((cell, column): ScreenRun =>
  {
    // A cell the cursor passed over holds no character, nor does the second cell of a glyph two cells wide.
    return { column: column, text: cell.getChars() || ' ', color: readCellColor(cell) };
  });

  return joinNeighbors(cellRuns, (last, next) =>
  {
    return last.color === next.color
      ? { column: last.column, text: `${last.text}${next.text}`, color: last.color }
      : null;
  });
};

const readRowText = (line: IBufferLine): string =>
{
  return line.translateToString(true);
};

// A terminal that shows stdout and stderr, as when neither is redirected: one headless xterm takes their writes in
// order, so a reader sees what the escape sequences leave on the screen.
export const buildHeadlessTerminalOutput = (params: {
  columns: number;
  hasColors: boolean;
}): HeadlessTerminalOutput =>
{
  const terminal = new xtermHeadless.Terminal({
    cols: params.columns,
    rows: HEADLESS_TERMINAL_ROW_COUNT,
    // A terminal driver turns each line feed of a process into a carriage return and a line feed.
    convertEol: true,
    allowProposedApi: true,
  });

  const writeToTerminal = (text: string): void =>
  {
    terminal.write(text);
  };

  const readLines = async (): Promise<IBufferLine[]> =>
  {
    // xterm takes its input in order, so the empty text is done once all before it is.
    await new Promise<void>((resolve) =>
    {
      terminal.write('', resolve);
    });

    const buffer = terminal.buffer.active;
    const lines = Array.from({ length: buffer.length }, (_, index) => buffer.getLine(index))
      .filter((line) => line !== undefined);

    return lines.slice(0, lines.findLastIndex((line) => readRowText(line) !== '') + 1);
  };

  return {
    output: { writeStdout: writeToTerminal, writeStderr: writeToTerminal },
    screen: { getColumns: () => params.columns, hasColors: params.hasColors },
    readScreen: async () => (await readLines()).map(readRow),
    readScreenRows: async () => (await readLines()).map(readRowText),
  };
};
