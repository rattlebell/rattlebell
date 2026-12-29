const choiceListFormat = new Intl.ListFormat('en', { style: 'long', type: 'disjunction' });

// Such as "bash, zsh, or fish".
export const formatChoices = (choices: readonly string[]): string =>
{
  return choiceListFormat.format(choices);
};
