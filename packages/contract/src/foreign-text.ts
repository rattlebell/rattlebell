import { z } from 'zod';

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
