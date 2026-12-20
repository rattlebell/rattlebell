import { Terminal } from '@xterm/headless';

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

export type HeadlessTerminalOutput = {
  output: TerminalOutput;
  screen: TerminalScreen;
  // The rows a terminal shows after all that was written, scrolled rows included, without the empty rows at the end.
  readScreenRows: () => Promise<string[]>;
};

const HEADLESS_TERMINAL_ROW_COUNT = 24;

// A terminal that shows stdout and stderr, as when neither is redirected: one list keeps their writes in order, and
// a headless xterm reads them, so a spec sees what the escape sequences leave on the screen.
export const buildHeadlessTerminalOutput = (params: {
  columns: number;
  hasColors: boolean;
}): HeadlessTerminalOutput =>
{
  const writes: string[] = [];

  const recordWrite = (text: string): void =>
  {
    writes.push(text);
  };

  return {
    output: { writeStdout: recordWrite, writeStderr: recordWrite },
    screen: { getColumns: () => params.columns, hasColors: params.hasColors },
    readScreenRows: async () =>
    {
      const terminal = new Terminal({
        cols: params.columns,
        rows: HEADLESS_TERMINAL_ROW_COUNT,
        // A terminal driver turns each line feed of a process into a carriage return and a line feed.
        convertEol: true,
        allowProposedApi: true,
      });

      await new Promise<void>((resolve) =>
      {
        terminal.write(writes.join(''), resolve);
      });

      const buffer = terminal.buffer.active;
      const rows = Array.from({ length: buffer.length }, (_, index) =>
      {
        return buffer.getLine(index)?.translateToString(true) ?? '';
      });

      terminal.dispose();

      return rows.slice(0, rows.findLastIndex((row) => row !== '') + 1);
    },
  };
};
