// Cuts between two characters, never inside one.
export const cutText = (text: string, maxLength: number): string =>
{
  if (text.length <= maxLength)
  {
    return text;
  }

  const cut = text.slice(0, maxLength);

  return cut.isWellFormed() ? cut : cut.slice(0, -1);
};
