import type { CompletionShell } from '@rattlebell/contract/commands';
import type { BellResult } from '@rattlebell/contract/errors';

import {
  commandCatalogue,
  COMPLETION_SHELLS,
  completionShellChoices,
  globalCommandOptions,
} from '@rattlebell/contract/commands';

import type { Command, CommandEntry } from '../command.ts';

import { formatCompletionScript } from '../lib/completion-scripts.ts';

export type CompletionResult = {
  shell: CompletionShell;
  script: string;
};

const isCompletionShell = (value: string): value is CompletionShell =>
{
  return COMPLETION_SHELLS.some((shell) => shell === value);
};

const parseCompletionShell = (positionals: string[]): BellResult<CompletionShell> =>
{
  const shell = positionals[0];

  if (positionals.length === 1 && shell !== undefined && isCompletionShell(shell))
  {
    return { success: true, value: shell };
  }

  const given = positionals.length === 0 ? 'no shell' : `"${positionals.join(' ')}"`;

  return {
    success: false,
    error: {
      code: 'invalid-request',
      message: `bell completion takes one shell, ${completionShellChoices}, and got ${given}.`,
      fix:
        `Run \`${commandCatalogue.completion.usage}\` with the shell you use, and load the script it prints from the startup file of the shell, as the section Shell completion of https://rattlebell.com/docs/install-the-cli#shell-completion shows.`,
    },
  };
};

// getCommands answers the table this command stands in, which is built only once this command is.
export const buildCompletionCommand = (
  getCommands: () => CommandEntry[],
): Command<'completion', CompletionResult> =>
{
  return {
    run: (input, context) =>
    {
      void context;

      const shell = parseCompletionShell(input.positionals);

      if (!shell.success)
      {
        return Promise.resolve(shell);
      }

      const script = formatCompletionScript({
        shell: shell.value,
        commands: getCommands(),
        globalOptions: globalCommandOptions,
      });

      return Promise.resolve({ success: true, value: { shell: shell.value, script: script } });
    },
    blocks: (result) =>
    {
      return [{ kind: 'verbatim', text: `${result.script}\n` }];
    },
  };
};
