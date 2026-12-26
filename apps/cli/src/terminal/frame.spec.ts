import { stripVTControlCharacters } from 'node:util';

import { describe, expect, it } from 'vitest';

import type { StageCell } from './animations.ts';

import { formatLiveFrame } from './frame.ts';

const cells: StageCell[] = [
  { glyph: '(', color: 'yellowBright' },
  { glyph: '◕', color: 'cyanBright' },
  { glyph: ')', color: 'yellowBright' },
  { glyph: ' ', color: null },
  { glyph: '✦', color: 'magentaBright' },
];

const formatSpecFrame = (params: {
  text: string;
  columns: number;
  hasColors: boolean;
  elapsedMs?: number;
}): string =>
{
  return formatLiveFrame({
    cells: cells,
    text: params.text,
    elapsedMs: params.elapsedMs ?? 0,
    columns: params.columns,
    hasColors: params.hasColors,
  });
};

describe('formatLiveFrame', () =>
{
  it.each([
    { elapsedMs: 999, end: 'Compiling hello' },
    { elapsedMs: 12_900, end: 'Compiling hello  12 s' },
    { elapsedMs: 125_000, end: 'Compiling hello  2 min 5 s' },
  ])('writes the time a step runs behind it after $elapsedMs ms', (example) =>
  {
    const frame = formatSpecFrame({
      text: 'Compiling hello',
      columns: 80,
      hasColors: false,
      elapsedMs: example.elapsedMs,
    });

    expect(frame).toBe(`(◕) ✦ ${example.end}`);
  });

  it('writes the stage, a blank, and the text, with no escape sequence on a screen without colors', () =>
  {
    const frame = formatSpecFrame({ text: 'Downloading 2/3', columns: 80, hasColors: false });

    expect(frame).toBe('(◕) ✦ Downloading 2/3');
  });

  it('colors a cell and leaves the glyphs and the text as they are', () =>
  {
    const frame = formatSpecFrame({ text: 'Downloading 2/3', columns: 80, hasColors: true });

    expect(frame).not.toBe('(◕) ✦ Downloading 2/3');
    expect(stripVTControlCharacters(frame)).toBe('(◕) ✦ Downloading 2/3');
  });

  it('writes each run of whitespace in the text as one blank, so a line break or a tab leaves the frame on one row', () =>
  {
    const frame = formatSpecFrame({ text: 'Compiling\n\tapp  now\r\n', columns: 80, hasColors: false });

    expect(frame).toBe('(◕) ✦ Compiling app now ');
  });

  it.each([
    { columns: 20, visible: '(◕) ✦ Downloading 2' },
    { columns: 7, visible: '(◕) ✦ ' },
    { columns: 6, visible: '(◕) ✦' },
    { columns: 4, visible: '(◕)' },
    { columns: 1, visible: '' },
    { columns: 0, visible: '' },
  ])('clips the frame to one column less than the $columns of the screen', (example) =>
  {
    for (const hasColors of [false, true])
    {
      const frame = formatSpecFrame({ text: 'Downloading 2/3', columns: example.columns, hasColors: hasColors });

      expect(stripVTControlCharacters(frame)).toBe(example.visible);
    }
  });
});
