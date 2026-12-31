// Whether no text stands twice.
export const hasUniqueTexts = (texts: string[]): boolean =>
{
  return new Set(texts).size === texts.length;
};
