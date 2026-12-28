import type { TextDocument } from 'vscode';

import { Diagnostic, DiagnosticSeverity, DiagnosticTag, Disposable, languages, workspace } from 'vscode';

import type { EntryMark } from '../core/entry-judgment.ts';
import type { MarkedEntry } from '../core/standing-marks.ts';
import type { RegistryLookups } from '../registry/package-lookup.ts';
import type { MarkSchedule } from './mark-schedule.ts';

import { formatEntryMark } from '../core/mark-text.ts';
import { judgeEntries } from '../registry/judge-entries.ts';
import { isManifestDocument } from './manifest-document.ts';
import { readManifestDocument, toEditorRange } from './manifest-reading.ts';
import { createMarkSchedule } from './mark-schedule.ts';

// The source of each diagnostic, by which the quick fix finds its own.
export const MARK_SOURCE = 'rattlebell';

const markSeverities = {
  'takes-nothing': DiagnosticSeverity.Information,
  'deprecated': DiagnosticSeverity.Information,
  'newer': DiagnosticSeverity.Hint,
} as const satisfies Record<EntryMark['kind'], DiagnosticSeverity>;

const buildDiagnostics = (document: TextDocument, marked: MarkedEntry): Diagnostic[] =>
{
  const range = toEditorRange(document, marked.entry.valueSpan);

  return marked.marks.map((mark) =>
  {
    const diagnostic = new Diagnostic(range, formatEntryMark(marked.entry.name, mark), markSeverities[mark.kind]);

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
  // Of each open document, by its address.
  const schedules = new Map<string, MarkSchedule>();

  const createDocumentSchedule = (document: TextDocument): MarkSchedule =>
  {
    return createMarkSchedule({
      judge: (isCanceled) =>
      {
        const reading = readManifestDocument(document);

        return judgeEntries({
          lookups: lookups,
          reading: reading,
          entries: reading.entries,
          isCanceled: isCanceled,
        });
      },
      draw: (entries) =>
      {
        collection.set(document.uri, entries.flatMap((entry) => buildDiagnostics(document, entry)));
      },
    });
  };

  const scheduleMarks = (document: TextDocument): void =>
  {
    if (!isManifestDocument(document))
    {
      return;
    }

    const key = document.uri.toString();
    const schedule = schedules.get(key) ?? createDocumentSchedule(document);

    schedules.set(key, schedule);
    schedule.scheduleDraw();
  };

  const removeMarks = (document: TextDocument): void =>
  {
    const key = document.uri.toString();

    schedules.get(key)?.dispose();
    schedules.delete(key);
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
      schedules.forEach((schedule) =>
      {
        schedule.dispose();
      });
      collection.dispose();
    }),
  );
};
