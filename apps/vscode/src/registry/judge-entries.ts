import type { Result } from '@rattlebell/contract/errors';

import { collectEachResultConcurrently } from '@rattlebell/contract/errors';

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

  return { entry: params.entry, judgment: judgeEntry({ plan: plan, answer: answer, now: new Date() }) };
};

// The judgments in the order of the entries, LOOKUP_CONCURRENCY at a time. null once the caller no longer waits.
export const judgeEntries = async (params: {
  lookups: RegistryLookups;
  reading: ManifestReading;
  entries: ManifestEntry[];
  isCanceled: () => boolean;
}): Promise<JudgedEntry[] | null> =>
{
  const judged = await collectEachResultConcurrently({
    items: params.entries,
    concurrency: LOOKUP_CONCURRENCY,
    loadResult: async (entry): Promise<Result<JudgedEntry, 'canceled'>> =>
    {
      if (params.isCanceled())
      {
        return { success: false, error: 'canceled' };
      }

      return {
        success: true,
        value: await judgeOneEntry({ lookups: params.lookups, reading: params.reading, entry: entry }),
      };
    },
  });

  // The caller can cancel while the last entries run, after which no entry starts that would find it.
  return judged.success && !params.isCanceled() ? judged.value : null;
};
