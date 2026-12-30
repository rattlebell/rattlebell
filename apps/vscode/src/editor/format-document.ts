import type { CancellationToken, TextEditor, WorkspaceFolder } from 'vscode';

import { findSourceExtension, sourceExtensionChoices } from '@rattlebell/contract/source-language';
import { ProgressLocation, Range, window, workspace } from 'vscode';

import { callBellFormat } from './format-process.ts';
import { isProjectFolder } from './manifest-document.ts';
import { readProjectProgram } from './settings.ts';

const format = async (editor: TextEditor, folder: WorkspaceFolder, token: CancellationToken): Promise<void> =>
{
  const { document } = editor;
  const version = document.version;

  if (!await isProjectFolder(folder, token))
  {
    if (!token.isCancellationRequested)
    {
      void window.showErrorMessage('Open the folder with rattlebell.json at its root to format this file.');
    }

    return;
  }

  const isCurrent = () =>
  {
    return window.activeTextEditor === editor && !document.isClosed && version === document.version
      && workspace.getWorkspaceFolder(document.uri)?.uri.toString() === folder.uri.toString();
  };

  if (!isCurrent())
  {
    return;
  }

  const text = document.getText();
  const abort = new AbortController();
  const listener = token.onCancellationRequested(() => abort.abort());
  const changed = workspace.onDidChangeTextDocument((event) =>
  {
    if (event.document === document && event.contentChanges.length > 0)
    {
      abort.abort();
    }
  });
  let formatted: string;

  try
  {
    formatted = await callBellFormat({
      ...readProjectProgram(),
      folderPath: folder.uri.fsPath,
      signal: abort.signal,
      path: workspace.asRelativePath(document.uri, false),
      text: text,
    });
  }
  catch (error)
  {
    if (!abort.signal.aborted && isCurrent())
    {
      void window.showErrorMessage(error instanceof Error ? error.message : String(error));
    }

    return;
  }
  finally
  {
    listener.dispose();
    changed.dispose();
  }

  // The result belongs to one version of this editor. Leave a newer edit, a different file or a cancelled run alone.
  if (abort.signal.aborted || !isCurrent() || formatted === text)
  {
    return;
  }

  const range = new Range(document.positionAt(0), document.positionAt(text.length));

  if (!await editor.edit((edit) => edit.replace(range, formatted)))
  {
    void window.showWarningMessage('Could not apply the formatting. Check the file and run bell fmt again.');
  }
};

export const formatDocument = async (): Promise<void> =>
{
  const editor = window.activeTextEditor;
  const uri = editor?.document.uri;
  const folder = uri?.scheme === 'file' ? workspace.getWorkspaceFolder(uri) : undefined;

  if (editor === undefined || uri === undefined || folder === undefined || findSourceExtension(uri.fsPath) === null)
  {
    void window.showErrorMessage(`Open a local ${sourceExtensionChoices} file in a rattlebell project to format it.`);

    return;
  }

  await window.withProgress({
    location: ProgressLocation.Notification,
    title: 'Formatting the open file with bell fmt',
    cancellable: true,
  }, (_, token) => format(editor, folder, token));
};
