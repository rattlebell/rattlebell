// What a terminal draws two columns wide: the East Asian scripts, their full-width forms, and emoji.
const wideCharacterExpression =
  /[\u1100-\u115f\u2e80-\ua4cf\ua960-\ua97f\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6\u{20000}-\u{3fffd}]|\p{Emoji_Presentation}/u;

// What joins the character before it, such as an accent of its own, a joiner, or a variation selector.
const joinedCharacterExpression = /[\p{Mn}\p{Me}\p{Cf}]/u;

export const measureCharacterColumns = (character: string): number =>
{
  if (joinedCharacterExpression.test(character))
  {
    return 0;
  }

  return wideCharacterExpression.test(character) ? 2 : 1;
};

// The columns a line takes on a terminal. A terminal that knows a sequence of emoji as one draws it narrower, never
// wider.
export const measureTextColumns = (text: string): number =>
{
  return Array.from(text).reduce((columns, character) => columns + measureCharacterColumns(character), 0);
};
