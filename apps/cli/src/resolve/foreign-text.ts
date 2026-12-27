// The format characters, such as a bidirectional override, those a font may leave out, such as a Hangul filler, and the
// control characters that are no white space. The blank braille pattern U+2800 is a symbol by its category, though nobody
// sees it.
const UNSEEN_CHARACTER_EXPRESSION = /[\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]|(?![\s\u0085])\p{Cc}/gu;

// \s holds the separators of a line and a paragraph, but not the next line U+0085.
const WHITE_SPACE_EXPRESSION = /[\s\u0085]+/gu;

// For a text somebody else wrote whose lines count, such as a message of the compiler, which quotes a source: its line
// breaks and tabs stay.
export const removeUnseenCharacters = (text: string): string =>
{
  return text.replaceAll(UNSEEN_CHARACTER_EXPRESSION, '');
};

// A text somebody else wrote, such as a license, as one line without a character nobody sees, so it can neither forge a
// line of its own nor reorder or hide what stands around it.
export const toOneLine = (text: string): string =>
{
  return removeUnseenCharacters(text).replaceAll(WHITE_SPACE_EXPRESSION, ' ').trim();
};

// For a text of somebody else inside a sentence of bell: it cannot close its quotes and go on as bell.
export const quoteForeignText = (text: string): string =>
{
  return `"${toOneLine(text).replaceAll('"', `'`)}"`;
};
