import type { DocumentFilter, TextDocument } from 'vscode';

import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest-file-name';
import { languages } from 'vscode';

export const manifestSelector: DocumentFilter = { scheme: 'file', pattern: `**/${MANIFEST_FILE_NAME}` };

export const isManifestDocument = (document: TextDocument): boolean =>
{
  return languages.match(manifestSelector, document) > 0;
};
