import type { PackageName } from '@rattlebell/contract/names';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { EntryJudgment, JudgedEntry } from '../core/entry-judgment.ts';
import type { LookupAnswer, LookupFailure } from '../core/lookup-plan.ts';
import type { RegistryLookups } from './package-lookup.ts';

import { readManifestText } from '../core/manifest-text.ts';
import { judgeEntries, LOOKUP_CONCURRENCY } from './judge-entries.ts';

type OpenLookup = {
  name: PackageName;
  answer: PromiseWithResolvers<LookupAnswer>;
};

type SpecJudging = {
  judged: Promise<JudgedEntry[] | null>;
  // The names of the lookups without an answer, in the order they were asked.
  listOpenNames: () => string[];
  // Answers every open lookup, the last one first, and lets what follows from the answers run.
  answerOpenLookups: () => Promise<void>;
  cancel: () => void;
};

const buildNames = (count: number): string[] =>
{
  return Array.from({ length: count }, (_, i) => `acme__part${i}`);
};

// An answer that tells its package from every other.
const buildFailure = (name: string): LookupFailure =>
{
  return { kind: 'registry-failed', error: { code: 'internal', message: name, fix: 'Try again.' } };
};

const buildUnjudged = (name: string): EntryJudgment =>
{
  return { kind: 'unjudged', reason: buildFailure(name) };
};

// Judges every entry of the dependencies over lookups that stay open until the spec answers them.
const startJudging = (dependencies: Record<string, unknown>): SpecJudging =>
{
  const reading = readManifestText(JSON.stringify({ dependencies: dependencies }));
  const openLookups: OpenLookup[] = [];
  const run = new AbortController();
  const lookups: RegistryLookups = {
    lookUpEntry: (lookup) =>
    {
      const answer = Promise.withResolvers<LookupAnswer>();

      openLookups.push({ name: lookup.name, answer: answer });

      return answer.promise;
    },
    searchNames: () => Promise.resolve(null),
  };

  return {
    judged: judgeEntries({
      lookups: lookups,
      reading: reading,
      entries: reading.entries,
      isCanceled: () => run.signal.aborted,
    }),
    listOpenNames: () => openLookups.map((lookup) => lookup.name),
    answerOpenLookups: async () =>
    {
      for (const lookup of openLookups.splice(0).toReversed())
      {
        lookup.answer.resolve(buildFailure(lookup.name));
      }

      await vi.advanceTimersByTimeAsync(0);
    },
    cancel: () =>
    {
      run.abort();
    },
  };
};

const startJudgingNames = (names: string[]): SpecJudging =>
{
  return startJudging(Object.fromEntries(names.map((name) => [name, '^1.0.0'])));
};

describe('judgeEntries', () =>
{
  beforeEach(() =>
  {
    vi.useFakeTimers();
  });

  afterEach(() =>
  {
    vi.useRealTimers();
  });

  it('gives the judgments in the order of the entries, with a bounded number of lookups open at once', async () =>
  {
    const names = buildNames(2 * LOOKUP_CONCURRENCY + 1);
    const spec = startJudgingNames(names);

    expect(spec.listOpenNames()).toEqual(names.slice(0, LOOKUP_CONCURRENCY));

    await spec.answerOpenLookups();

    expect(spec.listOpenNames()).toEqual(names.slice(LOOKUP_CONCURRENCY, 2 * LOOKUP_CONCURRENCY));

    await spec.answerOpenLookups();

    expect(spec.listOpenNames()).toEqual(names.slice(2 * LOOKUP_CONCURRENCY));

    await spec.answerOpenLookups();

    const judged = await spec.judged;

    expect(judged?.map(({ entry }) => entry.name)).toEqual(names);
    expect(judged?.map(({ judgment }) => judgment)).toEqual(names.map(buildUnjudged));
  });

  it('answers null and asks nothing more once canceled while entries wait for a lookup', async () =>
  {
    const spec = startJudgingNames(buildNames(LOOKUP_CONCURRENCY + 1));

    spec.cancel();
    await spec.answerOpenLookups();

    expect(spec.listOpenNames()).toEqual([]);
    expect(await spec.judged).toBeNull();
  });

  it('answers null once canceled during the last lookup', async () =>
  {
    const spec = startJudgingNames(buildNames(LOOKUP_CONCURRENCY + 1));

    await spec.answerOpenLookups();

    expect(spec.listOpenNames()).toHaveLength(1);

    spec.cancel();
    await spec.answerOpenLookups();

    expect(await spec.judged).toBeNull();
  });

  it('asks nothing for an entry the file itself settles', async () =>
  {
    const spec = startJudging({ acme__http: { path: '../http' } });

    expect(spec.listOpenNames()).toEqual([]);
    expect(await spec.judged).toMatchObject([{ judgment: { kind: 'unjudged', reason: { kind: 'path' } } }]);
  });
});
