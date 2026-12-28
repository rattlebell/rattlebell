import type { TextDocument } from 'vscode';

import { Diagnostic, DiagnosticSeverity, DiagnosticTag, Disposable, languages, workspace } from 'vscode';

import type { EntryMark } from '../core/entry-judgment.ts';
import type { RegistryLookups } from '../registry/package-lookup.ts';
import type { JudgedEntry } from './manifest-reading.ts';

import { formatEntryMark } from '../core/mark-text.ts';
import { isManifestDocument } from './manifest-document.ts';
import { judgeEntries, readManifestDocument, toEditorRange } from './manifest-reading.ts';

// The source of each diagnostic, by which the quick fix finds its own.
export const MARK_SOURCE = 'rattlebell';

const DRAW_DELAY_MS = 500;

const markSeverities = {
  'takes-nothing': DiagnosticSeverity.Information,
  'deprecated': DiagnosticSeverity.Information,
  'newer': DiagnosticSeverity.Hint,
} as const satisfies Record<EntryMark['kind'], DiagnosticSeverity>;

const buildDiagnostics = (document: TextDocument, judged: JudgedEntry): Diagnostic[] =>
{
  if (judged.judgment.kind !== 'judged')
  {
    return [];
  }

  const range = toEditorRange(document, judged.entry.valueSpan);

  return judged.judgment.marks.map((mark) =>
  {
    const diagnostic = new Diagnostic(range, formatEntryMark(judged.entry.name, mark), markSeverities[mark.kind]);

    diagnostic.source = MARK_SOURCE;

    if (mark.kind === 'deprecated')
    {
      diagnostic.tags = [DiagnosticTag.Deprecated];
    }

    return diagnostic;
  });
};

// Keeps the marks of every open rattlebell.json until it is disposed.
export const startMarks = (lookups: RegistryLookups): Disposable =>
{
  const collection = languages.createDiagnosticCollection('rattlebell');
  // The last run of each open document, by its address.
  const runs = new Map<string, AbortController>();

  const drawMarks = async (document: TextDocument, signal: AbortSignal): Promise<void> =>
  {
    const reading = readManifestDocument(document);
    const judged = await judgeEntries({
      lookups: lookups,
      reading: reading,
      entries: reading.entries,
      isCanceled: () => signal.aborted,
    });

    if (judged !== null)
    {
      collection.set(document.uri, judged.flatMap((entry) => buildDiagnostics(document, entry)));
    }
  };

  const scheduleMarks = (document: TextDocument): void =>
  {
    if (!isManifestDocument(document))
    {
      return;
    }

    const key = document.uri.toString();
    const run = new AbortController();
    const timer = setTimeout(() =>
    {
      void drawMarks(document, run.signal);
    }, DRAW_DELAY_MS);

    run.signal.addEventListener('abort', () =>
    {
      clearTimeout(timer);
    });
    runs.get(key)?.abort();
    runs.set(key, run);
  };

  const removeMarks = (document: TextDocument): void =>
  {
    const key = document.uri.toString();

    runs.get(key)?.abort();
    runs.delete(key);
    collection.delete(document.uri);
  };

  workspace.textDocuments.forEach(scheduleMarks);

  return Disposable.from(
    workspace.onDidOpenTextDocument(scheduleMarks),
    workspace.onDidChangeTextDocument((event) =>
    {
      // A save raises the event too, with the same version of the document.
      if (event.contentChanges.length > 0)
      {
        scheduleMarks(event.document);
      }
    }),
    workspace.onDidCloseTextDocument(removeMarks),
    new Disposable(() =>
    {
      runs.forEach((run) =>
      {
        run.abort();
      });
      collection.dispose();
    }),
  );
};
