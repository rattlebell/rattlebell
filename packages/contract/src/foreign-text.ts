import { z } from 'zod';

import { cutText } from './reported-text.ts';

// What the sources of a package say, which a stranger wrote, in a form every reader can show. The schemas here clean what
// they parse and refuse no string: a rule that refuses would make a released bell refuse a whole document once it changes.

// The characters no line holds: each could forge a line, an escape sequence, or a reordered text where the line is shown,
// a run of the blank braille pattern U+2800 or of a Hangul filler by the empty cells it draws. The joiners of Join_Control
// do none of it, and Persian, Indic scripts, and emoji need them.
export const lineRefusedCharacters = /(?!\p{Join_Control})[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u115F\u1160\u2800\u3164\uFFA0]/gu;

// Shows that something stood in its place, where nothing at all would make another word.
const REPLACEMENT_CHARACTER = '\uFFFD';

const toForeignText = (text: string): string =>
{
  // A lone surrogate becomes the same character, since encodeURIComponent throws at one and other languages refuse the
  // JSON that holds it.
  return text.toWellFormed()
    .replaceAll('\r\n', '\n')
    .replaceAll(lineRefusedCharacters, (character) =>
    {
      return character === '\n' || character === '\t' ? character : REPLACEMENT_CHARACTER;
    });
};

const toForeignLine = (text: string): string =>
{
  return toForeignText(text).replaceAll(/[\n\t]/gu, ' ');
};

// A text whose lines count, such as a doc comment: its line breaks and tabs stay.
export const foreignTextSchema = z.string().overwrite(toForeignText).brand<'ForeignText'>();

export type ForeignText = z.infer<typeof foreignTextSchema>;

// A text of one line, such as a name.
export const foreignLineSchema = z.string().overwrite(toForeignLine).brand<'ForeignLine'>();

export type ForeignLine = z.infer<typeof foreignLineSchema>;

// The format characters, such as a bidirectional override, those a font may leave out, such as a Hangul filler, and the
// control characters that are no white space. The blank braille pattern U+2800 is a symbol by its category, though nobody
// sees it.
const unseenCharacterExpression = /[\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]|(?![\s\u0085])\p{Cc}/gu;

// The tabs and the line breaks, the next line U+0085 and the separators of a line and a paragraph among them.
const lineBreakOrTabExpression = /[\t-\r\u0085\u2028\u2029]/gu;

// The line breaks and tabs go first, since the expression may hold them too and would join the words around one.
const toOneLineWithout = (text: string, refusedCharacters: RegExp): string =>
{
  return text
    .replaceAll(lineBreakOrTabExpression, ' ')
    .replaceAll(refusedCharacters, '')
    .replaceAll(/\s+/gu, ' ')
    .trim();
};

// For a text somebody else wrote whose lines count, such as a message of the compiler, which quotes a source: its line
// breaks and tabs stay.
export const removeUnseenCharacters = (text: string): string =>
{
  return text.replaceAll(unseenCharacterExpression, '');
};

// A text somebody else wrote, such as a license, as one line without a character nobody sees, so it can neither forge a
// line of its own nor reorder or hide what stands around it.
export const toOneLine = (text: string): string =>
{
  return toOneLineWithout(text, unseenCharacterExpression);
};

// The message of a yank or a deprecation as one line, or a one-line text of an advisory, such as its summary. It keeps
// the joiners and the variation selectors, which the contract lets such a text hold, since scripts and emoji need them.
export const toVersionNoticeLine = (message: string): string =>
{
  return toOneLineWithout(message, lineRefusedCharacters);
};

// For a finished line of somebody else inside a sentence of bell: it cannot close its quotes and go on as bell.
export const quoteForeignLine = (line: string): string =>
{
  return `"${line.replaceAll('"', `'`)}"`;
};

export const quoteForeignText = (text: string): string =>
{
  return quoteForeignLine(toOneLine(text));
};

const SHORT_LINE_MAX_LENGTH = 120;

// As toOneLine, for a text of any length: a long one is cut, with dots where it goes on.
export const toShortLine = (text: string): string =>
{
  const line = toOneLine(text);

  return line.length > SHORT_LINE_MAX_LENGTH ? `${cutText(line, SHORT_LINE_MAX_LENGTH)}...` : line;
};

// A short line inside a sentence of bell that sets its commands in backticks, so no part of the text reads as one.
export const quoteShortLine = (text: string): string =>
{
  return quoteForeignLine(toShortLine(text).replaceAll('`', `'`));
};
