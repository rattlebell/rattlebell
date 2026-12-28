import { describe, expect, it } from 'vitest';

import {
  foreignLineSchema,
  foreignTextSchema,
  quoteForeignText,
  quoteShortLine,
  toOneLine,
  toShortLine,
  toVersionNoticeLine,
} from './foreign-text.ts';

describe.each([
  { name: 'foreignTextSchema', schema: foreignTextSchema },
  { name: 'foreignLineSchema', schema: foreignLineSchema },
])('$name', (testCase) =>
{
  it.each([
    { kind: 'symbols of a contract', text: 'a ≤ result.0 → ∀ n, n ∈ ℕ' },
    // The zero-width non-joiner of a Persian word, and the joiner and the variation selector of an emoji.
    { kind: 'joiners and an emoji selector', text: 'می\u200Cشود 👨\u200D💻 ⚠\uFE0F' },
    { kind: 'nothing', text: '' },
  ])('keeps a text of $kind as it is', (kept) =>
  {
    expect(testCase.schema.parse(kept.text)).toBe(kept.text);
  });

  it.each([
    { kind: 'an escape sequence', text: 'a\u001B[2Jb', cleaned: 'a\uFFFD[2Jb' },
    { kind: 'a lone carriage return', text: 'a\rb', cleaned: 'a\uFFFDb' },
    { kind: 'a line separator', text: 'a\u2028b', cleaned: 'a\uFFFDb' },
    { kind: 'a bidirectional override', text: 'a\u202Eb', cleaned: 'a\uFFFDb' },
    { kind: 'a zero-width space', text: 'a\u200Bb', cleaned: 'a\uFFFDb' },
    { kind: 'a Hangul filler', text: 'a\u3164b', cleaned: 'a\uFFFDb' },
    { kind: 'a lone surrogate', text: 'a\uD800b', cleaned: 'a\uFFFDb' },
  ])('puts U+FFFD in the place of $kind', (cleanedCase) =>
  {
    expect(testCase.schema.parse(cleanedCase.text)).toBe(cleanedCase.cleaned);
  });

  it('changes nothing in a text it cleaned before', () =>
  {
    const cleaned = testCase.schema.parse('a\r\r\n\tb\u202E\uD800');

    expect(testCase.schema.parse(cleaned)).toBe(cleaned);
  });
});

it('keeps the lines and the tabs of a text, each line with the one break', () =>
{
  expect(foreignTextSchema.parse('fn a(\r\n\tb: u8,\n)')).toBe('fn a(\n\tb: u8,\n)');
});

it('puts a line on one line', () =>
{
  expect(foreignLineSchema.parse('acme\r\nInstalled\n1\tpackage')).toBe('acme Installed 1 package');
});

describe('toOneLine', () =>
{
  it.each([
    { title: 'a plain text as it is', text: 'MIT OR Apache-2.0', line: 'MIT OR Apache-2.0' },
    { title: 'letters beyond ASCII as they are', text: 'Größe 你好', line: 'Größe 你好' },
    { title: 'line breaks as one blank', text: 'MIT\r\n\nproved: yes', line: 'MIT proved: yes' },
    { title: 'a next line, a line, and a paragraph separator', text: 'a\u0085b\u2028c\u2029d', line: 'a b c d' },
    { title: 'tabs and wide blanks as one blank', text: 'a\t \u00a0\u3000b', line: 'a b' },
    { title: 'no blank around the text', text: '\n MIT \n', line: 'MIT' },
    { title: 'an escape sequence without its escape', text: '\u001b[2JMIT\u009b0m', line: '[2JMIT0m' },
    { title: 'no bidirectional override', text: '\u202eTIM\u202c \u2066x\u2069', line: 'TIM x' },
    { title: 'no zero-width character', text: 'M\u200bI\ufeffT\u200d', line: 'MIT' },
    { title: 'no Hangul filler', text: 'M\u3164I\u115fT', line: 'MIT' },
    { title: 'no joiner and no variation selector', text: 'M\u034fI\ufe0fT', line: 'MIT' },
    { title: 'no blank braille pattern', text: 'M\u2800IT', line: 'MIT' },
    { title: 'nothing of a text that only looks empty', text: '\u3164\u115f\u034f\ufe0f\u2800', line: '' },
    { title: 'no blank for a character taken out between two', text: 'a \u200b\u0007 b', line: 'a b' },
    { title: 'nothing of a text without a visible character', text: '\u200b\n\u0000', line: '' },
  ])('answers $title', (example) =>
  {
    expect(toOneLine(example.text)).toBe(example.line);
  });
});

describe('toVersionNoticeLine', () =>
{
  it.each([
    { title: 'a joiner between letters', text: 'می\u200cخواهم', line: 'می\u200cخواهم' },
    {
      title: 'a joined emoji with its selector',
      text: '\u2764\ufe0f\u200d\u{1f525}',
      line: '\u2764\ufe0f\u200d\u{1f525}',
    },
    { title: 'no bidirectional override', text: '\u202eOld\u202c \u2066x\u2069', line: 'Old x' },
    { title: 'an escape sequence without its escape', text: '\u001b[2JOld\u009b0m', line: '[2JOld0m' },
    { title: 'no filler', text: 'O\u115f\u1160l\u2800d\u3164\u3164.\uffa0', line: 'Old.' },
    { title: 'line breaks and tabs as one blank', text: 'Old.\r\n\tUse\u0085a\u2028b\u2029c', line: 'Old. Use a b c' },
    { title: 'no blank around the text', text: '\n Old. \u0000', line: 'Old.' },
  ])('answers $title', (example) =>
  {
    expect(toVersionNoticeLine(example.text)).toBe(example.line);
  });
});

describe('quoteForeignText', () =>
{
  it('answers one line in quotes the text cannot close', () =>
  {
    expect(quoteForeignText('broken").\nRun "bell add other')).toBe(`"broken'). Run 'bell add other"`);
  });
});

describe('toShortLine', () =>
{
  it.each([
    { title: 'a text of 120 characters whole', text: 'a'.repeat(120), line: 'a'.repeat(120) },
    { title: 'a longer text cut, with dots', text: 'a'.repeat(121), line: `${'a'.repeat(120)}...` },
    { title: 'no half of a character', text: `${'a'.repeat(119)}\u{1f525}`, line: `${'a'.repeat(119)}...` },
    { title: 'a text by what is seen of it', text: `${'\u200b'.repeat(200)}a\nb`, line: 'a b' },
  ])('answers $title', (example) =>
  {
    expect(toShortLine(example.text)).toBe(example.line);
  });
});

describe('quoteShortLine', () =>
{
  it('answers one short line in quotes without a command in it', () =>
  {
    expect(quoteShortLine('run `bell add other` "now"')).toBe(`"run 'bell add other' 'now'"`);
    expect(quoteShortLine('a'.repeat(500))).toBe(`"${'a'.repeat(120)}..."`);
  });
});
