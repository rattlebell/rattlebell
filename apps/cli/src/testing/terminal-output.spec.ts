import { styleText } from 'node:util';
import { describe, expect, it } from 'vitest';

import { terminalColors } from '../terminal/colors.ts';
import { buildHeadlessTerminalOutput } from './terminal-output.ts';

describe('buildHeadlessTerminalOutput', () =>
{
  it('reads each color bell draws with under its name', async () =>
  {
    const terminal = buildHeadlessTerminalOutput({ columns: 20, hasColors: true });

    for (const color of terminalColors)
    {
      terminal.output.writeStdout(`${styleText(color, color, { validateStream: false })}\n`);
    }

    expect(await terminal.readScreen()).toEqual(terminalColors.map((color) =>
    {
      return [{ column: 0, text: color, color: color }];
    }));
  });

  it('reads neighboring cells of one color as one run at its column', async () =>
  {
    const terminal = buildHeadlessTerminalOutput({ columns: 20, hasColors: true });

    terminal.output.writeStdout('  \x1b[32m✓\x1b[39m Added\x1b[3C\x1b[31ma\x1b[39m\x1b[31mb\x1b[39m\n');

    expect(await terminal.readScreen()).toEqual([[
      { column: 0, text: '  ', color: null },
      { column: 2, text: '✓', color: 'green' },
      { column: 3, text: ' Added   ', color: null },
      { column: 12, text: 'ab', color: 'red' },
    ]]);
    expect(await terminal.readScreenRows()).toEqual(['  ✓ Added   ab']);
  });

  it('reads a glyph two cells wide as one glyph in the text of a row, and as two positions in a run', async () =>
  {
    const terminal = buildHeadlessTerminalOutput({ columns: 20, hasColors: true });

    terminal.output.writeStdout('日本 x');

    expect(await terminal.readScreenRows()).toEqual(['日本 x']);
    expect(await terminal.readScreen()).toEqual([[{ column: 0, text: '日 本  x', color: null }]]);
  });

  it('goes on with the same screen after a read', async () =>
  {
    const terminal = buildHeadlessTerminalOutput({ columns: 20, hasColors: true });

    terminal.output.writeStderr('Resolving');

    expect(await terminal.readScreenRows()).toEqual(['Resolving']);

    terminal.output.writeStderr('\r\x1b[K');
    terminal.output.writeStdout('\nAdded\n\n');

    expect(await terminal.readScreen()).toEqual([[], [{ column: 0, text: 'Added', color: null }]]);
    expect(await terminal.readScreenRows()).toEqual(['', 'Added']);
  });

  it('reads the rows that scrolled off the screen too', async () =>
  {
    const terminal = buildHeadlessTerminalOutput({ columns: 20, hasColors: true });
    const lines = Array.from({ length: 60 }, (_, index) => `line ${index}`);

    terminal.output.writeStdout(lines.join('\n'));

    expect(await terminal.readScreenRows()).toEqual(lines);
  });

  it('throws for a color bell does not draw with', async () =>
  {
    const terminal = buildHeadlessTerminalOutput({ columns: 20, hasColors: true });

    terminal.output.writeStdout('\x1b[34mblue\x1b[39m');

    await expect(terminal.readScreen()).rejects.toThrow('the color 4');
  });
});
