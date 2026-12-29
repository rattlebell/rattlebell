import type { CommandEntry } from '../command.ts';

import { parseCommandArguments, readCommandLine } from '../command-line.ts';

// A whole line of bell, without the word bell, read to the input its command gets; a line without a command ends the
// spec.
export const parseSpecLine = (
  argv: string[],
  commandEntries: CommandEntry[],
): ReturnType<typeof parseCommandArguments> =>
{
  const line = readCommandLine(argv, commandEntries);

  if (line.entry === null)
  {
    throw new Error(`No command of the spec stands in ${argv.join(' ')}.`);
  }

  return parseCommandArguments(line.entry, line);
};
