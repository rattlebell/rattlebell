// `^` and `~` are plain inside a word, but `~` expands at its start, so a word starts with neither.
const SHELL_SAFE_ARGUMENT_EXPRESSION = /^[\w@%+=:,./-][\w@%+=:,./^~-]*$/u;

// A single quote ends a quoted text in bash and zsh, so each one inside closes the quote, stands escaped, and opens it
// again.
export const quotePosixShellText = (text: string): string =>
{
  return `'${text.replaceAll(`'`, `'\\''`)}'`;
};

// The argument as a POSIX shell reads it back unchanged, quoted only when it holds a character the shell would read.
export const quoteShellArgument = (argument: string): string =>
{
  if (SHELL_SAFE_ARGUMENT_EXPRESSION.test(argument))
  {
    return argument;
  }

  return quotePosixShellText(argument);
};

// The options of a call bell suggests, by their long names without the dashes. A call that lacks one holds null for an
// option with a value, and false for one without.
export type CallOptions = Record<string, string | boolean | null>;

export const listOptionWords = (options: CallOptions): string[] =>
{
  return Object.entries(options).flatMap(([name, value]) =>
  {
    if (value === null || value === false)
    {
      return [];
    }

    return value === true ? [`--${name}`] : [`--${name}`, quoteShellArgument(value)];
  });
};
