import type { TextDocument } from 'vscode';

import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest-file-name';

// The entry of the extension imports this file before it loads the features, so it imports no schema.
export const isManifestDocument = (document: TextDocument): boolean =>
{
  return document.uri.scheme === 'file' && document.uri.path.endsWith(`/${MANIFEST_FILE_NAME}`);
};
