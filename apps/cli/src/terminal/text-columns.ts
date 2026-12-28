import { eastAsianWidth } from 'get-east-asian-width';

// A character with what joins it, such as an accent of its own, a joiner, or the selector that draws it as an emoji.
const drawnCharacterExpression = /.[\p{Mn}\p{Me}\p{Join_Control}]*/gsu;

// Wide beside what Unicode calls so: an emoji, a sign the selector U+FE0F draws as one, and the circled numbers U+3248 to
// U+324F, whose width Unicode leaves open.
const furtherWideExpression = /\p{Emoji_Presentation}|\ufe0f|[\u3248-\u324f]/u;

const measureDrawnCharacter = (character: string): number =>
{
  return furtherWideExpression.test(character) ? 2 : eastAsianWidth(character.codePointAt(0) ?? 0);
};

// The most columns a terminal takes for the text: one that joins a sequence of emoji into one sign takes fewer.
export const measureTextColumns = (text: string): number =>
{
  return text.matchAll(drawnCharacterExpression).reduce((columns, [character]) =>
  {
    return columns + measureDrawnCharacter(character);
  }, 0);
};

// The start of the text that fits into the width, at least one character, so a cut always moves on.
export const takeFittingStart = (text: string, width: number): string =>
{
  let start = '';
  let columns = 0;

  for (const [character] of text.matchAll(drawnCharacterExpression))
  {
    columns += measureDrawnCharacter(character);

    if (columns > width && start !== '')
    {
      return start;
    }

    start += character;
  }

  return start;
};
