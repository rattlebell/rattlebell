import type { ProgramName } from '@rattlebell/contract/names';
import type { CancellationToken, WorkspaceFolder } from 'vscode';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { PACKAGE_PROGRAM_MAX_COUNT } from '@rattlebell/contract/limits';
import { programNameSchema } from '@rattlebell/contract/names';
import { CODE_FOLDER_NAME, programRootFileNames, PROGRAMS_FOLDER_NAME } from '@rattlebell/contract/source-folders';
import { FileType, ProcessExecution, Task, TaskGroup, TaskScope, Uri, workspace } from 'vscode';

import type { ExtensionSettings } from './settings.ts';

import { PROJECT_TASK_TYPE } from '../core/bell-command.ts';
import {
  buildProjectTaskArguments,
  findTaskRootProgram,
  programTaskActions,
  projectTaskActions,
} from '../core/project-task.ts';
import { findProjectManifest, isProjectFolder } from './manifest-document.ts';
import { readExtensionSettings } from './settings.ts';

const planExecution = (
  folder: WorkspaceFolder,
  action: unknown,
  settings: ExtensionSettings,
  bin?: unknown,
): ProcessExecution | null =>
{
  const folderPath = folder.uri.fsPath;
  const args = buildProjectTaskArguments({ ...settings, action: action, bin: bin, folderPath: folderPath });

  return args === null ? null : new ProcessExecution(settings.bellPath, args, { cwd: folderPath });
};

// VS Code matches a configured task to the one we offer by its whole definition, including bin.
// Find the names on disk without starting bell or reading the sources.
const listFolderPrograms = async (folder: WorkspaceFolder, token: CancellationToken): Promise<ProgramName[]> =>
{
  const bins = Uri.joinPath(folder.uri, PROGRAMS_FOLDER_NAME);
  const entries = await workspace.fs.readDirectory(bins).then((value) => value, () => []);
  const names = entries.flatMap(([entry, type]) =>
  {
    const name = programNameSchema.safeParse(entry);
    return type === FileType.Directory && name.success ? [name.data] : [];
  });

  if (token.isCancellationRequested || names.length > PACKAGE_PROGRAM_MAX_COUNT)
  {
    return [];
  }

  const found = await Promise.all(names.map(async (name) =>
  {
    for (const file of programRootFileNames)
    {
      if (token.isCancellationRequested)
      {
        break;
      }

      const path = Uri.joinPath(bins, name, CODE_FOLDER_NAME, file);
      if (await workspace.fs.stat(path).then((stat) => stat.type === FileType.File, () => false))
      {
        return name;
      }
    }

    return null;
  }));

  return found.filter((name) => name !== null).toSorted(compareCodeUnits);
};

// Keep listing tasks cheap even if a large file happens to be named rattlebell.json.
const TASK_MANIFEST_MAX_BYTES = 1024 * 1024;

export const listProjectTasks = async (token: CancellationToken): Promise<Task[]> =>
{
  const settings = readExtensionSettings();
  const folders = workspace.workspaceFolders ?? [];
  const lists = await Promise.all(folders.map(async (folder) =>
  {
    const tasks: Task[] = [];
    const manifest = await findProjectManifest(folder, token);
    if (manifest === null)
    {
      return tasks;
    }

    const addTask = (action: typeof projectTaskActions[number], bin?: ProgramName): void =>
    {
      const execution = planExecution(folder, action, settings, bin);
      if (execution === null)
      {
        return;
      }

      const definition = { type: PROJECT_TASK_TYPE, action: action, ...(bin === undefined ? {} : { bin: bin }) };
      const label = bin === undefined ? `bell ${action}` : `bell ${action} --bin ${bin}`;
      const task = new Task(definition, folder, label, 'rattlebell', execution, []);

      if (action === 'build')
      {
        task.group = TaskGroup.Build;
      }
      else if (action === 'test')
      {
        task.group = TaskGroup.Test;
      }

      tasks.push(task);
    };

    for (const action of projectTaskActions)
    {
      addTask(action);
    }

    const names = new Set<ProgramName>();
    if (manifest.stat.type === FileType.File && manifest.stat.size <= TASK_MANIFEST_MAX_BYTES)
    {
      const bytes = await workspace.fs.readFile(manifest.uri).then((value) => value, () => undefined);
      const root = bytes === undefined ? null : findTaskRootProgram(new TextDecoder().decode(bytes));
      if (root !== null)
      {
        names.add(root);
      }
    }

    if (!token.isCancellationRequested)
    {
      for (const name of await listFolderPrograms(folder, token))
      {
        names.add(name);
      }
    }

    for (const name of names)
    {
      for (const action of programTaskActions)
      {
        addTask(action, name);
      }
    }

    return tasks;
  }));

  return token.isCancellationRequested ? [] : lists.flat();
};

export const resolveProjectTask = async (task: Task, token: CancellationToken): Promise<Task | undefined> =>
{
  const folders = workspace.workspaceFolders ?? [];
  const folder = task.scope === TaskScope.Workspace && folders.length === 1 ? folders[0] : task.scope;

  if (typeof folder !== 'object' || !await isProjectFolder(folder, token))
  {
    return undefined;
  }

  const execution = planExecution(folder, task.definition['action'], readExtensionSettings(), task.definition['bin']);

  if (execution === null)
  {
    return undefined;
  }

  // VS Code requires the very same definition, and the user may have set a label and a group.
  task.execution = execution;

  return task;
};
