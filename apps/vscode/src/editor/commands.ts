import type { WorkspaceFolder } from 'vscode';

import { dirname, sep } from 'node:path';

import { ProcessExecution, Task, TaskRevealKind, tasks, TaskScope, Uri, window, workspace } from 'vscode';

import type { BellCommand } from '../core/bell-arguments.ts';

import { buildBellArguments } from '../core/bell-arguments.ts';
import { isManifestDocument } from './manifest-document.ts';
import { readExtensionSettings, REGISTRY_ADDRESS_TEXT } from './settings.ts';

const listLocalFolders = (): WorkspaceFolder[] =>
{
  return (workspace.workspaceFolders ?? []).filter((folder) => folder.uri.scheme === 'file');
};

// undefined once the user picks none.
const pickLocalFolder = async (folders: WorkspaceFolder[]): Promise<string | undefined> =>
{
  const items = folders.map((folder) =>
  {
    return { label: folder.name, description: folder.uri.fsPath, folderPath: folder.uri.fsPath };
  });
  const picked = await window.showQuickPick(items, { placeHolder: 'The folder in which bell starts' });

  return picked?.folderPath;
};

const findActiveFolder = (): string | null =>
{
  const document = window.activeTextEditor?.document;

  if (document === undefined || document.uri.scheme !== 'file')
  {
    return null;
  }

  const counts = isManifestDocument(document) || workspace.getWorkspaceFolder(document.uri) !== undefined;

  return counts ? dirname(document.uri.fsPath) : null;
};

const isFolderWithin = (folderPath: string, outerPath: string): boolean =>
{
  // The root of a drive ends in the separator already.
  return folderPath === outerPath || folderPath.startsWith(outerPath.endsWith(sep) ? outerPath : `${outerPath}${sep}`);
};

// bell reads the project above its folder from the disk. false once a file did not save.
const saveManifestsAbove = async (folderPath: string): Promise<boolean> =>
{
  const unsaved = workspace.textDocuments.filter((document) =>
  {
    return document.isDirty && isManifestDocument(document)
      && isFolderWithin(folderPath, dirname(document.uri.fsPath));
  });
  const saved = await Promise.all(unsaved.map((document) => document.save()));

  return !saved.includes(false);
};

// undefined once the user cancels.
const askBellCommand = async (kind: BellCommand['kind']): Promise<BellCommand | undefined> =>
{
  switch (kind)
  {
    case 'install':
    case 'outdated':
      return { kind: kind };
    case 'add':
    {
      const text = await window.showInputBox({
        title: 'Add a dependency (bell add)',
        prompt: 'The package, with a range where you want one, such as @acme/http or acme__http@^1.0.0',
        validateInput: (value) => value.trim() === '' ? 'Name a package.' : null,
      });

      return text === undefined ? undefined : { kind: kind, packageText: text.trim() };
    }
  }
};

export const runBellCommand = async (kind: BellCommand['kind']): Promise<void> =>
{
  // The enablement of package.json holds for the user alone: another extension can call the command.
  if (!workspace.isTrusted)
  {
    void window.showErrorMessage('rattlebell starts bell only in a trusted workspace. Trust this one first.');

    return;
  }

  const settings = readExtensionSettings();

  if (settings.registryOrigin === null)
  {
    void window.showErrorMessage(REGISTRY_ADDRESS_TEXT);

    return;
  }

  if (settings.bellPath === '')
  {
    void window.showErrorMessage('The setting rattlebell.bellPath names no program. It takes bell, or the path of it.');

    return;
  }

  const localFolders = listLocalFolders();
  const [firstFolder, ...otherFolders] = localFolders;
  const activeFolder = findActiveFolder();

  if (activeFolder === null && firstFolder === undefined)
  {
    void window.showErrorMessage('rattlebell needs a folder on this machine. Open the folder of your project first.');

    return;
  }

  const folderPath = activeFolder
    ?? (otherFolders.length === 0 ? firstFolder?.uri.fsPath : await pickLocalFolder(localFolders));

  if (folderPath === undefined)
  {
    return;
  }

  const command = await askBellCommand(kind);

  if (command === undefined)
  {
    return;
  }

  const bellArguments = buildBellArguments(command, settings.registryOrigin);

  // VS Code replaces a variable such as ${command:id} in a task, and has no way to escape one.
  if ([folderPath, ...bellArguments].some((text) => text.includes('${')))
  {
    void window.showErrorMessage('rattlebell starts bell with no folder and no package that holds the characters ${.');

    return;
  }

  if (!await saveManifestsAbove(folderPath))
  {
    void window.showErrorMessage('rattlebell.json did not save, so bell was not started. Save it, then try again.');

    return;
  }

  const task = new Task(
    { type: 'process' },
    workspace.getWorkspaceFolder(Uri.file(folderPath)) ?? TaskScope.Workspace,
    `bell ${kind}`,
    'rattlebell',
    new ProcessExecution(settings.bellPath, bellArguments, { cwd: folderPath }),
  );

  task.presentationOptions = { reveal: TaskRevealKind.Always, close: false };

  await tasks.executeTask(task);
};
