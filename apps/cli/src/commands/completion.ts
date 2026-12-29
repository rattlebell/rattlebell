import type { CompletionShell } from '@rattlebell/contract/commands';
import type { BellResult } from '@rattlebell/contract/errors';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import {
  commandCatalogue,
  COMPLETION_SHELLS,
  completionShellChoices,
  globalCommandOptions,
} from '@rattlebell/contract/commands';
import { formatPackageDisplayName, listPackageNames } from '@rattlebell/contract/names';

import type { Command, CommandEntry, FolderContext } from '../command.ts';

import { formatCompletionScript } from '../lib/completion-scripts.ts';

export type CompletionResult = {
  shell: CompletionShell;
  script: string;
} | {
  list: 'scripts' | 'packages';
  names: string[];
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
): Command<'completion', CompletionResult, FolderContext> =>
{
  return {
    run: async (input, context) =>
    {
      const { list } = input.options;

      if (list !== null)
      {
        if ((list !== 'scripts' && list !== 'packages') || input.positionals.length > 0)
        {
          return {
            success: false,
            error: {
              code: 'invalid-request',
              message: 'A completion list takes one kind of name and no shell.',
              fix: 'Run `bell completion --list scripts` or `bell completion --list packages`.',
            },
          };
        }

        // A shell that only loads the script at startup needs no project schemas.
        const { loadProject } = await import('../lib/project.ts');
        const { getDirectDependencies } = await import('@rattlebell/contract/manifest');

        // A missing or half-written manifest is ordinary while completing. Only validated names reach the shell.
        const project = await loadProject(context.cwd);

        if (!project.success)
        {
          return { success: true, value: { list: list, names: [] } };
        }

        const manifest = project.value.manifest;
        const names = list === 'scripts'
          ? Object.keys(manifest.scripts)
          : listPackageNames(getDirectDependencies(manifest)).map(formatPackageDisplayName);

        return { success: true, value: { list: list, names: names.toSorted(compareCodeUnits) } };
      }

      const shell = parseCompletionShell(input.positionals);

      if (!shell.success)
      {
        return shell;
      }

      const script = formatCompletionScript({
        shell: shell.value,
        commands: getCommands(),
        globalOptions: globalCommandOptions,
      });

      return { success: true, value: { shell: shell.value, script: script } };
    },
    blocks: (result) =>
    {
      if ('names' in result)
      {
        return result.names.length === 0 ? [] : [{ kind: 'verbatim', text: `${result.names.join('\n')}\n` }];
      }

      return [{ kind: 'verbatim', text: `${result.script}\n` }];
    },
  };
};
