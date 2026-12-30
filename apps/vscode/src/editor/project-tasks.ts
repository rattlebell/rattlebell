import type { CancellationToken, WorkspaceFolder } from 'vscode';

import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest-file-name';
import { FileType, ProcessExecution, Task, TaskGroup, TaskScope, Uri, workspace } from 'vscode';

import type { ExtensionSettings } from './settings.ts';

import { PROJECT_TASK_TYPE } from '../core/bell-command.ts';
import { buildProjectTaskArguments, projectTaskActions } from '../core/project-task.ts';
import { readExtensionSettings } from './settings.ts';

// Asking for tasks reads no manifest and starts no program.
const isProjectFolder = async (folder: WorkspaceFolder, token: CancellationToken): Promise<boolean> =>
{
  if (!workspace.isTrusted || token.isCancellationRequested || folder.uri.scheme !== 'file')
  {
    return false;
  }

  const manifest = Uri.joinPath(folder.uri, MANIFEST_FILE_NAME);
  const stat = await workspace.fs.stat(manifest).then((value) => value, () => undefined);

  return stat !== undefined && (stat.type & FileType.File) !== 0 && !token.isCancellationRequested;
};

const planExecution = (
  folder: WorkspaceFolder,
  action: unknown,
  settings: ExtensionSettings,
): ProcessExecution | null =>
{
  const folderPath = folder.uri.fsPath;
  const args = buildProjectTaskArguments({ ...settings, action: action, folderPath: folderPath });

  return args === null ? null : new ProcessExecution(settings.bellPath, args, { cwd: folderPath });
};

export const listProjectTasks = async (token: CancellationToken): Promise<Task[]> =>
{
  const settings = readExtensionSettings();
  const folders = workspace.workspaceFolders ?? [];
  const lists = await Promise.all(folders.map(async (folder) =>
  {
    const tasks: Task[] = [];

    if (!await isProjectFolder(folder, token))
    {
      return tasks;
    }

    for (const action of projectTaskActions)
    {
      const execution = planExecution(folder, action, settings);

      if (execution === null)
      {
        continue;
      }

      const definition = { type: PROJECT_TASK_TYPE, action: action };
      const task = new Task(definition, folder, `bell ${action}`, 'rattlebell', execution, []);

      if (action === 'build')
      {
        task.group = TaskGroup.Build;
      }
      else if (action === 'test')
      {
        task.group = TaskGroup.Test;
      }

      tasks.push(task);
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

  const execution = planExecution(folder, task.definition['action'], readExtensionSettings());

  if (execution === null)
  {
    return undefined;
  }

  // VS Code requires the very same definition, and the user may have set a label and a group.
  task.execution = execution;

  return task;
};
