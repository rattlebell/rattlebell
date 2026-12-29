import type { CodeActionProvider } from 'vscode';

import { CodeAction, CodeActionKind, WorkspaceEdit } from 'vscode';

import type { RegistryLookups } from '../registry/package-lookup.ts';

import { judgeEntries } from '../registry/judge-entries.ts';
import { listEntriesAt, readManifestDocument, toEditorRange } from './manifest-reading.ts';
import { MARK_SOURCE } from './marks.ts';

export const createQuickFixProvider = (lookups: RegistryLookups): CodeActionProvider =>
{
  return {
    provideCodeActions: async (document, range, context, token) =>
    {
      const version = document.version;
      const reading = readManifestDocument(document);
      const judged = await judgeEntries({
        lookups: lookups,
        reading: reading,
        entries: listEntriesAt({ document: document, reading: reading, range: range }),
        isCanceled: () => token.isCancellationRequested || document.version !== version,
      });

      return (judged ?? []).flatMap(({ entry, judgment }) =>
      {
        if (judgment.kind !== 'judged' || judgment.newRange === null)
        {
          return [];
        }

        const valueRange = toEditorRange(document, entry.valueSpan);
        const action = new CodeAction(`Use ${judgment.newRange}`, CodeActionKind.QuickFix);

        action.edit = new WorkspaceEdit();
        action.edit.replace(document.uri, valueRange, JSON.stringify(judgment.newRange));
        action.diagnostics = context.diagnostics.filter((diagnostic) =>
        {
          return diagnostic.source === MARK_SOURCE && diagnostic.range.isEqual(valueRange);
        });

        return [action];
      });
    },
  };
};
