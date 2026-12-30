import type { CancellationToken, DocumentFilter, FileStat, TextDocument, WorkspaceFolder } from 'vscode';

import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest-file-name';
import { FileType, languages, Uri, workspace } from 'vscode';

export const manifestSelector: DocumentFilter = { scheme: 'file', pattern: `**/${MANIFEST_FILE_NAME}` };

export const isManifestDocument = (document: TextDocument): boolean =>
{
  return languages.match(manifestSelector, document) > 0;
};

// Tasks, Test Explorer and Problems take the same local folders. Checking for a manifest reads none of its contents.
export const findProjectManifest = async (
  folder: WorkspaceFolder,
  token: CancellationToken,
): Promise<{ uri: Uri; stat: FileStat; } | null> =>
{
  if (!workspace.isTrusted || token.isCancellationRequested || folder.uri.scheme !== 'file')
  {
    return null;
  }

  const manifest = Uri.joinPath(folder.uri, MANIFEST_FILE_NAME);
  const stat = await workspace.fs.stat(manifest).then((value) => value, () => undefined);

  return stat !== undefined && (stat.type & FileType.File) !== 0 && !token.isCancellationRequested
    ? { uri: manifest, stat: stat }
    : null;
};

export const isProjectFolder = async (folder: WorkspaceFolder, token: CancellationToken): Promise<boolean> =>
{
  return await findProjectManifest(folder, token) !== null;
};
