import type { JudgedEntry } from '../core/entry-judgment.ts';
import type { ManifestEntry, ManifestReading } from '../core/manifest-text.ts';
import type { RegistryLookups } from './package-lookup.ts';

import { judgeEntry } from '../core/entry-judgment.ts';
import { planEntry } from '../core/lookup-plan.ts';

export const LOOKUP_CONCURRENCY = 6;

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
