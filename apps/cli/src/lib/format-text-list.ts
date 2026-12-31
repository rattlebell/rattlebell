let textListFormat: Intl.ListFormat | undefined;

// Such as `a, b, and c`. The format is built at the first use, since loading the locale data takes time at a start.
export const formatTextList = (texts: string[]): string =>
{
  textListFormat ??= new Intl.ListFormat('en', { style: 'long', type: 'conjunction' });

  return textListFormat.format(texts);
};
