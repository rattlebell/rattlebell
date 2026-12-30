import type { WorkspaceFolder } from 'vscode';

import { dirname, sep } from 'node:path';

import { isFolderWithin } from '@rattlebell/contract/folder-paths';
import { formatPackageDisplayName } from '@rattlebell/contract/names';
import { ProcessExecution, Task, TaskRevealKind, tasks, TaskScope, Uri, window, workspace } from 'vscode';

import type { BellCommand, BellCommandKind } from '../core/bell-command.ts';

import { planBellStart } from '../core/bell-start.ts';
import { settingNames } from '../core/setting-names.ts';
import { isManifestDocument } from './manifest-document.ts';
import { listEntriesAt, readManifestDocument } from './manifest-reading.ts';
import { readExtensionSettings, REGISTRY_ADDRESS_TEXT } from './settings.ts';

const listLocalFolders = (): WorkspaceFolder[] =>
{
  return (workspace.workspaceFolders ?? []).filter((folder) => folder.uri.scheme === 'file');
};

// null once the user picks none.
const pickLocalFolder = async (folders: WorkspaceFolder[]): Promise<string | null> =>
{
  const items = folders.map((folder) =>
  {
    return { label: folder.name, description: folder.uri.fsPath, folderPath: folder.uri.fsPath };
  });
  const picked = await window.showQuickPick(items, { placeHolder: 'The folder in which bell starts' });

  return picked?.folderPath ?? null;
};

const findActiveFolder = (): string | null =>
{
  const document = window.activeTextEditor?.document;

  if (document === undefined || document.uri.scheme !== 'file')
  {
    return null;
  }

  const isProjectFile = isManifestDocument(document) || workspace.getWorkspaceFolder(document.uri) !== undefined;

  return isProjectFile ? dirname(document.uri.fsPath) : null;
};

// bell reads the project above its folder from the disk. false once a file did not save.
const saveManifestsAbove = async (folderPath: string): Promise<boolean> =>
{
  const unsaved = workspace.textDocuments.filter((document) =>
  {
    return document.isDirty && isManifestDocument(document)
      && isFolderWithin({ folderPath: folderPath, outerPath: dirname(document.uri.fsPath), separator: sep });
  });
  const saved = await Promise.all(unsaved.map((document) => document.save()));

  return !saved.includes(false);
};

// Only one entry under one cursor or selection gives an unambiguous name.
const findActiveDependency = (): string | null =>
{
  const editor = window.activeTextEditor;

  if (editor === undefined || editor.selections.length !== 1 || !isManifestDocument(editor.document))
  {
    return null;
  }

  const { document, selection } = editor;
  const [entry, ...others] = listEntriesAt({
    document: document,
    reading: readManifestDocument(document),
    range: selection,
  });

  return entry !== undefined && others.length === 0 ? formatPackageDisplayName(entry.name) : null;
};

// null once the user cancels.
const askBellCommand = async (kind: BellCommandKind): Promise<BellCommand | null> =>
{
  switch (kind)
  {
    case 'install':
    case 'outdated':
    case 'tree':
      return { kind: kind };
    case 'dependents':
    case 'why':
    {
      const text = findActiveDependency() ?? await window.showInputBox({
        title: kind === 'why' ? 'Explain a dependency (bell why)' : 'Show dependents of a package (bell tree --invert)',
        prompt: 'The name of a direct or indirect dependency, such as @acme/http',
        validateInput: (value) => value.trim() === '' ? 'Name a package.' : null,
      });

      return text === undefined ? null : { kind: kind, packageText: text.trim() };
    }
    case 'add':
    {
      const text = await window.showInputBox({
        title: 'Add a dependency (bell add)',
        prompt: 'The package, with a range where you want one, such as @acme/http or acme__http@^1.0.0',
        validateInput: (value) => value.trim() === '' ? 'Name a package.' : null,
      });

      return text === undefined ? null : { kind: kind, packageText: text.trim() };
    }
  }
};

export const runBellCommand = async (kind: BellCommandKind): Promise<void> =>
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
    void window.showErrorMessage(
      `The setting ${settingNames.bellPath} names no program. It takes bell, or the path of it.`,
    );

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
    ?? (otherFolders.length === 0 ? firstFolder?.uri.fsPath ?? null : await pickLocalFolder(localFolders));

  if (folderPath === null)
  {
    return;
  }

  const command = await askBellCommand(kind);

  if (command === null)
  {
    return;
  }

  const start = planBellStart({
    command: command,
    registryOrigin: settings.registryOrigin,
    folderPath: folderPath,
  });

  if (start.kind === 'holds-variable')
  {
    void window.showErrorMessage(
      'rattlebell did not start bell: the folder or the package holds ${, which VS Code would replace.',
    );

    return;
  }

  if (!await saveManifestsAbove(folderPath))
  {
    void window.showErrorMessage('rattlebell.json did not save, so bell was not started. Save it, then try again.');

    return;
  }

  const task = new Task(
    // contributes.taskDefinitions declares no such type: it would offer one in tasks.json that nothing answers for.
    start.definition,
    workspace.getWorkspaceFolder(Uri.file(folderPath)) ?? TaskScope.Workspace,
    kind === 'dependents' ? 'bell tree --invert' : `bell ${kind}`,
    'rattlebell',
    new ProcessExecution(settings.bellPath, start.definition.arguments, { cwd: start.definition.folderPath }),
  );

  task.presentationOptions = { reveal: TaskRevealKind.Always, close: false };

  await tasks.executeTask(task);
};
