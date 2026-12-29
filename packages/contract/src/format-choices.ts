// The command catalogue and several schemas build these English lists at import time. Keep that path
// free of the cost of starting the locale data, even for a run that prints only the version.
export const formatChoices = (choices: readonly string[]): string =>
{
  if (choices.length <= 2)
  {
    return choices.join(' or ');
  }

  return `${choices.slice(0, -1).join(', ')}, or ${choices.at(-1)}`;
};
