import type { IBufferCell, IBufferLine } from '@xterm/headless';

// Node.js finds no named export in the bundle of xterm, which is CommonJS.
import xtermHeadless from '@xterm/headless';

import type { TerminalColor } from '../terminal/colors.ts';
import type { TerminalOutput, TerminalScreen } from '../terminal/index.ts';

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
  // The text of those rows.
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

// Object.keys widens the keys of the table to string; the table holds no key beyond TerminalColor.
const terminalColors = Object.keys(colorPaletteIndexes) as TerminalColor[];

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
  const row: ScreenRow = [];

  for (const [column, cell] of writtenCells.entries())
  {
    // A cell the cursor passed over holds no character.
    const glyph = cell.getChars() || ' ';
    const color = readCellColor(cell);
    const last = row.at(-1);

    if (last?.color === color)
    {
      last.text += glyph;
    }
    else
    {
      row.push({ column: column, text: glyph, color: color });
    }
  }

  return row;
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

  const readScreen = async (): Promise<ScreenRow[]> =>
  {
    // xterm takes its input in order, so the empty text is done once all before it is.
    await new Promise<void>((resolve) =>
    {
      terminal.write('', resolve);
    });

    const buffer = terminal.buffer.active;
    const rows = Array.from({ length: buffer.length }, (_, index) => buffer.getLine(index))
      .map((line) => line === undefined ? [] : readRow(line));

    return rows.slice(0, rows.findLastIndex((row) => row.length > 0) + 1);
  };

  return {
    output: { writeStdout: writeToTerminal, writeStderr: writeToTerminal },
    screen: { getColumns: () => params.columns, hasColors: params.hasColors },
    readScreen: readScreen,
    readScreenRows: async () =>
    {
      const rows = await readScreen();

      return rows.map((row) => row.map((run) => run.text).join(''));
    },
  };
};
