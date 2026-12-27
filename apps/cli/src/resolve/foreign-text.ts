// The control characters without those that break a line or stand as white space. The blank braille pattern U+2800 is a
// symbol by its category, though nobody sees it.
const UNSEEN_CHARACTER_EXPRESSION = /[\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]|(?![\s\u0085])\p{Cc}/gu;

// \s holds the separators of a line and a paragraph, but not the next line U+0085.
const WHITE_SPACE_EXPRESSION = /[\s\u0085]+/gu;

// A text somebody else wrote, such as a license, as one line without a character nobody sees, so it can neither forge a
// line of its own nor reorder or hide what stands around it.
export const toOneLine = (text: string): string =>
{
  return text.replaceAll(UNSEEN_CHARACTER_EXPRESSION, '').replaceAll(WHITE_SPACE_EXPRESSION, ' ').trim();
};
