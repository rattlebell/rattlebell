import type { TextDocument, Uri, WorkspaceFolder } from 'vscode';

import { findSourceLanguage } from '@rattlebell/contract/source-language';
import { window, workspace } from 'vscode';

export type OpenSource = {
  folder: WorkspaceFolder;
  uri: Uri;
  // Relative to the folder, with forward slashes.
  path: string;
};

// The document of the active editor, where it is a saved Rattle file. Else it says what to do, before a long run starts.
export const findOpenSource = (document: TextDocument | undefined): OpenSource | null =>
{
  const folder = document?.uri.scheme === 'file' ? workspace.getWorkspaceFolder(document.uri) : undefined;

  if (document === undefined || folder === undefined || findSourceLanguage(document.uri.fsPath) !== 'rattle')
  {
    void window.showErrorMessage('Open a local .rt or .rs file in a rattlebell project to run bell mutate on it.');

    return null;
  }

  if (document.isDirty)
  {
    void window.showErrorMessage('Save the open file first. bell mutate reads the saved sources.');

    return null;
  }

  return { folder: folder, uri: document.uri, path: workspace.asRelativePath(document.uri, false) };
};
