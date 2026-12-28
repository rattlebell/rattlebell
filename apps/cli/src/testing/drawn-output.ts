import { stripVTControlCharacters } from 'node:util';

import type { Block, OutputReader } from '../output/blocks.ts';

import { drawPersonBlocks } from '../terminal/draw-person.ts';
import { drawPlainBlocks } from '../terminal/draw-plain.ts';

const SPEC_COLUMNS = 100;

type SpecReaderOptions = {
  isVerbose?: boolean;
  platform?: string;
  // The width of the terminal of a person.
  columns?: number;
};

type BuildBlocks = (reader: OutputReader) => Block[];

const buildSpecReader = (form: OutputReader['form'], options: SpecReaderOptions): OutputReader =>
{
  return { form: form, isVerbose: options.isVerbose ?? false, platform: options.platform ?? 'linux' };
};

// What stands on a terminal without colors for a person who called bell as b.
export const drawSpecPerson = (
  buildBlocks: BuildBlocks,
  // The terminal has SPEC_COLUMNS when columns is left out.
  options: SpecReaderOptions & { columns?: number; } = {},
): string =>
{
  const blocks = buildBlocks(buildSpecReader('person', options));
  const view = { columns: options.columns ?? SPEC_COLUMNS, programName: 'b' };
  const text = drawPersonBlocks(blocks, { ...view, hasColors: false });
  const coloredText = drawPersonBlocks(blocks, { ...view, hasColors: true });

  // A color adds nothing a person without colors misses.
  if (stripVTControlCharacters(coloredText) !== text)
  {
    throw new Error(`The text with colors says something else: ${coloredText}`);
  }

  return text;
};

// What a pipe, CI, or an agent reads.
export const drawSpecPlain = (buildBlocks: BuildBlocks, options: SpecReaderOptions = {}): string =>
{
  const text = drawPlainBlocks(buildBlocks(buildSpecReader('plain', options)));

  if (stripVTControlCharacters(text) !== text)
  {
    throw new Error(`The plain text holds an escape sequence: ${JSON.stringify(text)}`);
  }

  return text;
};

type SpecCommand<TResult> = {
  blocks: (result: TResult, reader: OutputReader) => Block[];
};

// Both forms of the result of a command.
export const drawSpecResult = <TResult>(
  command: SpecCommand<TResult>,
  result: TResult,
  options: SpecReaderOptions = {},
): { person: string; plain: string; } =>
{
  const buildBlocks: BuildBlocks = (reader) => command.blocks(result, reader);

  return { person: drawSpecPerson(buildBlocks, options), plain: drawSpecPlain(buildBlocks, options) };
};
