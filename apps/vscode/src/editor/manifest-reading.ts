import type { TextDocument } from 'vscode';

import { Range } from 'vscode';

import type { ManifestEntry, ManifestReading, TextSpan } from '../core/manifest-text.ts';

import { readManifestText } from '../core/manifest-text.ts';

export const toEditorRange = (document: TextDocument, span: TextSpan): Range =>
{
  return new Range(document.positionAt(span.start), document.positionAt(span.end));
};

// The entries whose key or value the range touches.
export const listEntriesAt = (params: {
  document: TextDocument;
  reading: ManifestReading;
  range: Range;
}): ManifestEntry[] =>
{
  return params.reading.entries.filter((entry) =>
  {
    return [entry.keySpan, entry.valueSpan].some((span) =>
    {
      return toEditorRange(params.document, span).intersection(params.range) !== undefined;
    });
  });
};

export const readManifestDocument = (document: TextDocument): ManifestReading =>
{
  return readManifestText(document.getText());
};
