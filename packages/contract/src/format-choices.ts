// The command catalogue and several schemas build these English lists at import time. Keep that path
// free of the cost of starting the locale data, even for a run that prints only the version.
const joinTextList = (texts: readonly string[], word: 'and' | 'or'): string =>
{
  if (texts.length <= 2)
  {
    return texts.join(` ${word} `);
  }

  return `${texts.slice(0, -1).join(', ')}, ${word} ${texts.at(-1)}`;
};

export const formatChoices = (choices: readonly string[]): string =>
{
  return joinTextList(choices, 'or');
};

export const formatTextList = (texts: readonly string[]): string =>
{
  return joinTextList(texts, 'and');
};
