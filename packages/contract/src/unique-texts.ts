// Whether no text stands twice.
export const hasUniqueTexts = (texts: string[]): boolean =>
{
  return new Set(texts).size === texts.length;
};

export const hasUniqueNames = (entries: { name: string; }[]): boolean =>
{
  return hasUniqueTexts(entries.map((entry) => entry.name));
};
