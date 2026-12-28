import type { SourceLanguage } from '@rattlebell/contract/source-language';

import type { FormatterLine } from './format-answer.ts';

import { describe, expect, it } from 'vitest';

import {
  buildAnttProject,
  prepareText,
  readFormatterLine,
  readFormatterRun,
  readKitModuleFolders,
  restoreText,
} from './format-answer.ts';

const encodeText = (text: string): Uint8Array =>
{
  return new TextEncoder().encode(text);
};

const prepareSpecText = (language: SourceLanguage, text: string): ReturnType<typeof prepareText> =>
{
  return prepareText({ language: language, content: encodeText(text) });
};

describe('prepareText', () =>
{
  it.each(['rattle', 'antt'] as const)('refuses a text of %s that is no UTF-8', (language) =>
  {
    expect(prepareText({ language: language, content: Uint8Array.of(0x61, 0xff) })).toEqual({
      kind: 'refused',
      answer: { kind: 'rejected', message: 'the text is not valid UTF-8', place: null },
    });
  });

  it.each(
    [
      { title: 'a text that ends its lines in LF', language: 'rattle', text: 'fn a() {}\nfn b() {}\n' },
      { title: 'an empty text', language: 'rattle', text: '' },
      { title: 'a byte order mark', language: 'rattle', text: '\uFEFFfn a() {}\n' },
      { title: 'a carriage return of AnTT', language: 'antt', text: 'a\r\nb\nc\r' },
    ] as const,
  )('hands on $title as it is', ({ language, text }) =>
  {
    expect(prepareSpecText(language, text)).toEqual({
      kind: 'ready',
      content: encodeText(text),
      hasTurnedLineEnds: false,
    });
  });

  it('hands on a Rattle text in CRLF as LF, with its byte order mark', () =>
  {
    expect(prepareSpecText('rattle', '\uFEFFa\r\nb\r\n')).toEqual({
      kind: 'ready',
      content: encodeText('\uFEFFa\nb\n'),
      hasTurnedLineEnds: true,
    });
  });

  it.each([
    { title: 'LF behind CRLF', text: 'a\r\nbc\nd\r\n', place: { line: 2, column: 3 } },
    { title: 'CRLF behind LF', text: 'a\nb\n\u{1F600}c\r\n', place: { line: 3, column: 3 } },
    { title: 'a carriage return alone', text: 'a\n// b\rc\n', place: { line: 2, column: 5 } },
    { title: 'a carriage return alone in the first line', text: 'ab\r', place: { line: 1, column: 3 } },
  ])('refuses a Rattle text with $title at its place', ({ text, place }) =>
  {
    expect(prepareSpecText('rattle', text)).toMatchObject({
      kind: 'refused',
      answer: { kind: 'rejected', place: place },
    });
  });
});

describe('restoreText', () =>
{
  it('gives the line ends back where they were turned', () =>
  {
    expect(restoreText({ hasTurnedLineEnds: true }, encodeText('\uFEFFa\nb\n'))).toEqual({
      success: true,
      value: encodeText('\uFEFFa\r\nb\r\n'),
    });
  });

  it('answers every other text as it is', () =>
  {
    expect(restoreText({ hasTurnedLineEnds: false }, encodeText('a\n'))).toEqual({
      success: true,
      value: encodeText('a\n'),
    });
  });

  it('fails for a carriage return the formatter left', () =>
  {
    expect(restoreText({ hasTurnedLineEnds: true }, encodeText('// a\r\n'))).toEqual({
      success: false,
      error: 'it wrote a carriage return into a text that had none',
    });
  });

  it('fails for a turned text that came back as no UTF-8', () =>
  {
    expect(restoreText({ hasTurnedLineEnds: true }, Uint8Array.of(0xff))).toMatchObject({ success: false });
  });
});

describe('buildAnttProject', () =>
{
  it('mounts the library and the modules of the kit for the copies', () =>
  {
    const text = buildAnttProject({
      toolchainFolderPath: '/toolchain',
      name: 'sources',
      sourceFolderPath: '.',
      moduleProjectPaths: { RattleSep: '/work/kit-modules/RattleSep' },
    });

    expect(JSON.parse(text)).toEqual({
      name: 'sources',
      src: '.',
      mounts: { std: '/toolchain/lib', native: '/toolchain/lib/native', RattleSep: '/work/kit-modules/RattleSep' },
    });
  });

  it('mounts the library alone for a module of the kit', () =>
  {
    const text = buildAnttProject({
      toolchainFolderPath: '/toolchain',
      name: 'RattleSep',
      sourceFolderPath: '/toolchain/prove/source/logic/sep/src',
      moduleProjectPaths: {},
    });

    expect(JSON.parse(text)).toEqual({
      name: 'RattleSep',
      src: '/toolchain/prove/source/logic/sep/src',
      mounts: { std: '/toolchain/lib', native: '/toolchain/lib/native' },
    });
  });
});

describe('readKitModuleFolders', () =>
{
  it('finds each module of the logic in the arguments of the steps', () =>
  {
    const recipe = [
      { label: '//library/core:core', args: ['interface', '--crate-name', 'core'] },
      { args: ['RattleGenerated=logic/generated/src', 'Alloc.antt=library/alloc/proofs/Alloc.antt'] },
      { args: ['RattleGenerated=logic/generated/src', 'RattleCallTable=external/+call_table+call_table/src'] },
    ];

    expect(readKitModuleFolders(JSON.stringify(recipe))).toEqual({
      RattleGenerated: 'logic/generated/src',
      RattleCallTable: 'external/+call_table+call_table/src',
    });
  });

  it.each([
    'RattleSep=../logic/src',
    'RattleSep=logic/../../src',
    'RattleSep=/logic/src',
    'RattleSep=logic//src',
    'RattleSep=',
    'Rattle/../Sep=logic/src',
    '../RattleSep=logic/src',
  ])('leaves out %s', (argument) =>
  {
    expect(readKitModuleFolders(JSON.stringify([{ args: [argument] }]))).toEqual({});
  });

  it.each(['', '{}', '[{"args":"RattleSep=logic/sep/src"}]'])('finds none in the text %j', (text) =>
  {
    expect(readKitModuleFolders(text)).toEqual({});
  });
});

const specCopyNames = new Set(['0.antt', '1.rt', '2.rt']);

const readSpecLine = (line: string): FormatterLine =>
{
  return readFormatterLine(line, specCopyNames);
};

const missingOperatorsText =
  '0.antt: not formatted: lines are broken by the fixities of operators, which antt reads off the modules that `use` lines name.';

describe('readFormatterLine', () =>
{
  it.each([
    {
      line: 'error: 2.rt: line 1: syntax error (UnclosedBrace)',
      copyName: '2.rt',
      answer: { kind: 'rejected', message: 'syntax error (UnclosedBrace)', place: { line: 1, column: 1 } },
    },
    {
      line: 'error: 1.rt: stream did not contain valid UTF-8',
      copyName: '1.rt',
      answer: { kind: 'rejected', message: 'stream did not contain valid UTF-8', place: null },
    },
    {
      line: '0.antt:1:12: Parse: carriage return (U+000D): use LF line endings',
      copyName: '0.antt',
      answer: {
        kind: 'rejected',
        message: 'Parse: carriage return (U+000D): use LF line endings',
        place: { line: 1, column: 12 },
      },
    },
    {
      line:
        `${missingOperatorsText} Mend what stops it at \`Rattle.app.specs.◌++◌\` (line 3): module \`sources\`: not found in library \`sources\` (no file /work/project/Lib.antt)`,
      copyName: '0.antt',
      answer: {
        kind: 'unsupported',
        message:
          'the formatter breaks lines by the fixities of operators, and it cannot read Rattle.app.specs.◌++◌, which line 3 uses',
      },
    },
    {
      line: missingOperatorsText,
      copyName: '0.antt',
      answer: {
        kind: 'unsupported',
        message:
          'the formatter breaks lines by the fixities of operators, and it cannot read those of a module the text uses',
      },
    },
    {
      line: '0.antt: not formatted: for a cause of its own',
      copyName: '0.antt',
      answer: { kind: 'rejected', message: 'not formatted: for a cause of its own', place: null },
    },
  ])('reads "$line" as the answer of its text', ({ line, copyName, answer }) =>
  {
    expect(readSpecLine(line)).toEqual({ kind: 'answer', copyName: copyName, answer: answer });
  });

  it('cuts a message to what an answer holds', () =>
  {
    const read = readSpecLine(`error: 1.rt: ${'a'.repeat(5000)}`);

    expect(read).toMatchObject({ kind: 'answer', answer: { message: 'a'.repeat(4096) } });
  });

  it.each([
    { line: 'error: 1.rt: Permission denied (os error 13)', copyName: '1.rt' },
    { line: 'error: missing.rt: No such file or directory (os error 2)', copyName: null },
    { line: 'error: 7.rt: line 1: syntax error (UnclosedBrace)', copyName: null },
    { line: 'error: usage: rattle_format FILE..', copyName: null },
    { line: 'antt: cannot read 0.antt: stream did not contain valid UTF-8', copyName: null },
  ])('reads "$line" as a fault of the run', ({ line, copyName }) =>
  {
    expect(readSpecLine(line)).toEqual({ kind: 'fault', copyName: copyName, line: line });
  });

  it.each(['', 'Unable to find image locally', '11.rt: a name of no copy', '1.rtx: another name'])(
    'reads "%s" as nothing',
    (line) =>
    {
      expect(readSpecLine(line)).toEqual({ kind: 'other' });
    },
  );
});

describe('readFormatterRun', () =>
{
  const refusedLine = readSpecLine('error: 2.rt: line 1: syntax error (UnclosedBrace)');

  it('takes the first line of each text', () =>
  {
    const run = readFormatterRun({
      outcome: { kind: 'exited', exitCode: 1 },
      lines: [refusedLine, readSpecLine('error: 2.rt: line 9: another'), readSpecLine('error: 1.rt: it is too large')],
      lastLine: null,
    });

    expect(run.success && [...run.value]).toEqual([
      ['2.rt', { kind: 'rejected', message: 'syntax error (UnclosedBrace)', place: { line: 1, column: 1 } }],
      ['1.rt', { kind: 'rejected', message: 'it is too large', place: null }],
    ]);
  });

  it('answers a text refused at a limit of the formatter, and leaves the others as laid out', () =>
  {
    expect(readFormatterRun({
      outcome: { kind: 'exited', exitCode: 3 },
      lines: [readSpecLine('0.antt:502:502: ResourceLimit: deep nesting')],
      lastLine: null,
    })).toEqual({
      success: true,
      value: new Map([
        ['0.antt', {
          kind: 'rejected',
          message: 'ResourceLimit: deep nesting',
          place: { line: 502, column: 502 },
        }],
      ]),
    });
  });

  it('holds no answer where the formatter refused nothing', () =>
  {
    expect(readFormatterRun({ outcome: { kind: 'exited', exitCode: 0 }, lines: [], lastLine: 'Pulling' })).toEqual({
      success: true,
      value: new Map(),
    });
  });

  it.each(
    [
      { title: 'an exit 1 that names no text', outcome: { kind: 'exited', exitCode: 1 }, lines: [] },
      { title: 'an exit 3 that names no text', outcome: { kind: 'exited', exitCode: 3 }, lines: [] },
      { title: 'an exit of another code', outcome: { kind: 'exited', exitCode: 2 }, lines: [refusedLine] },
      { title: 'a signal', outcome: { kind: 'killed', signal: 'SIGKILL' }, lines: [refusedLine] },
      { title: 'a program that did not start', outcome: { kind: 'not-started', errorCode: 'EACCES' }, lines: [] },
    ] as const,
  )('fails for $title with the last line', ({ outcome, lines }) =>
  {
    expect(readFormatterRun({ outcome: outcome, lines: [...lines], lastLine: 'the last line' })).toEqual({
      success: false,
      error: 'the last line',
    });
  });

  it('fails where the formatter wrote nothing', () =>
  {
    expect(readFormatterRun({ outcome: { kind: 'exited', exitCode: 1 }, lines: [], lastLine: null })).toEqual({
      success: false,
      error: 'it says no more',
    });
  });

  it.each([0, 1, 3])('fails at the exit code %i with the line of a fault, not with a later one', (exitCode) =>
  {
    const faultText = 'antt: cannot read 0.antt: stream did not contain valid UTF-8';

    expect(readFormatterRun({
      outcome: { kind: 'exited', exitCode: exitCode },
      lines: [refusedLine, readSpecLine(faultText)],
      lastLine: 'a later line',
    })).toEqual({ success: false, error: faultText });
  });
});
