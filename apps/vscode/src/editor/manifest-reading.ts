import type { TextDocument } from 'vscode';

import { Range } from 'vscode';

import type { EntryJudgment } from '../core/entry-judgment.ts';
import type { ManifestEntry, ManifestReading, TextSpan } from '../core/manifest-text.ts';
import type { RegistryLookups } from '../registry/package-lookup.ts';

import { judgeEntry } from '../core/entry-judgment.ts';
import { planEntry } from '../core/lookup-plan.ts';
import { readManifestText } from '../core/manifest-text.ts';

const LOOKUP_CONCURRENCY = 6;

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

export type JudgedEntry = {
  entry: ManifestEntry;
  judgment: EntryJudgment;
};

const judgeOneEntry = async (params: {
  lookups: RegistryLookups;
  reading: ManifestReading;
  entry: ManifestEntry;
}): Promise<JudgedEntry> =>
{
  const plan = planEntry(params.reading, params.entry);

  if (plan.kind === 'settled')
  {
    return { entry: params.entry, judgment: plan.judgment };
  }

  const answer = await params.lookups.lookUpEntry(plan.lookup);

  return { entry: params.entry, judgment: judgeEntry({ plan: plan, lookup: answer, now: new Date() }) };
};

// The judgments in the order of the entries, LOOKUP_CONCURRENCY at a time. null once the caller no longer waits.
export const judgeEntries = async (params: {
  lookups: RegistryLookups;
  reading: ManifestReading;
  entries: ManifestEntry[];
  isCanceled: () => boolean;
}): Promise<JudgedEntry[] | null> =>
{
  const judged: JudgedEntry[] = [];

  for (let i = 0; i < params.entries.length; i += LOOKUP_CONCURRENCY)
  {
    if (params.isCanceled())
    {
      return null;
    }

    const entries = params.entries.slice(i, i + LOOKUP_CONCURRENCY);

    judged.push(
      ...await Promise.all(entries.map((entry) =>
      {
        return judgeOneEntry({ lookups: params.lookups, reading: params.reading, entry: entry });
      })),
    );
  }

  return params.isCanceled() ? null : judged;
};
