import type { CompletionList, CompletionShell } from '@rattlebell/contract/commands';
import type { BellResult } from '@rattlebell/contract/errors';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import {
  commandCatalogue,
  COMPLETION_LISTS,
  COMPLETION_SHELLS,
  completionShellChoices,
  globalCommandOptions,
} from '@rattlebell/contract/commands';
import { formatPackageDisplayName, listPackageNames } from '@rattlebell/contract/names';

import type { Command, CommandEntry, FolderContext } from '../command.ts';
import type { Project } from '../lib/project.ts';

import { formatCompletionScript } from '../lib/completion-scripts.ts';

export type CompletionResult = {
  shell: CompletionShell;
  script: string;
} | {
  list: CompletionList;
  names: string[];
};

const isCompletionList = (value: string): value is CompletionList =>
{
  return COMPLETION_LISTS.some((list) => list === value);
};

const listProjectNames = async (project: Project, list: CompletionList): Promise<string[]> =>
{
  const { manifest, folderPath } = project;

  switch (list)
  {
    case 'scripts':
      return Object.keys(manifest.scripts);
    case 'packages':
    {
      const { getDirectDependencies } = await import('@rattlebell/contract/manifest');

      return listPackageNames(getDirectDependencies(manifest)).map(formatPackageDisplayName);
    }
    case 'dependencies':
    {
      const { loadLockfile } = await import('../lib/lockfile.ts');
      const { collectNamesReachableFromManifest } = await import('../lib/locked-packages.ts');
      const lockfile = await loadLockfile(folderPath);
      // When the lockfile is missing or still being written, the manifest still gives the direct names.
      const packages = lockfile.success ? lockfile.value?.packages ?? {} : {};
      const graph = collectNamesReachableFromManifest(manifest, packages);

      return [...graph.keys()].map(formatPackageDisplayName);
    }
    case 'run':
    case 'run-programs':
    case 'programs':
    {
      const { loadFolderPrograms } = await import('../lib/installed-packages.ts');
      const { listPackageProgramNames } = await import('@rattlebell/proof-system/proof-project');
      const programs = await loadFolderPrograms({
        folderPath: folderPath,
        packageName: manifest.name,
        rootFilePath: manifest.root,
      });

      const programNames = programs.success
        ? listPackageProgramNames({
          packageName: manifest.name,
          rootFilePath: manifest.root,
          programs: programs.value,
        })
        : [];
      const scripts = list === 'run' ? Object.keys(manifest.scripts) : [];
      const names = [...new Set([...programNames, ...scripts])];

      // A script wins a shared name, even with a build option, which a script refuses. --bin reaches the program.
      return list === 'run-programs' ? names.filter((name) => !Object.hasOwn(manifest.scripts, name)) : names;
    }
    case 'tests':
    {
      const { loadPackageTestNames } = await import('@rattlebell/proof-system/package/tests');
      const { attemptFileSystemCall } = await import('../lib/file-system.ts');
      const names = await attemptFileSystemCall({
        action: 'read the test files of',
        path: folderPath,
        call: () => loadPackageTestNames(folderPath),
      });

      return names.success ? names.value : [];
    }
  }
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
        if (!isCompletionList(list) || input.positionals.length > 0)
        {
          return {
            success: false,
            error: {
              code: 'invalid-request',
              message: 'A completion list takes one kind of name and no shell.',
              fix: `Run \`bell completion --list <${COMPLETION_LISTS.join('|')}>\`.`,
            },
          };
        }

        // A shell that only loads the script at startup needs no project schemas.
        const { loadProject } = await import('../lib/project.ts');

        // A missing or half-written manifest is ordinary while completing. Only validated names reach the shell.
        const project = await loadProject(context.cwd);

        if (!project.success)
        {
          return { success: true, value: { list: list, names: [] } };
        }

        const names = await listProjectNames(project.value, list);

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
