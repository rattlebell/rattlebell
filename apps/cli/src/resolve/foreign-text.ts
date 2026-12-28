import { versionNoticeRefusedCharacters } from '@rattlebell/contract/package-document';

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
  return toOneLineWithout(message, versionNoticeRefusedCharacters);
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
