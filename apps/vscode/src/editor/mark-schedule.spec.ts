import type { FakeRegistryAnswer } from '@rattlebell/contract/client.fixtures';

import { buildJsonAnswer, createFakeRegistry, UNREACHABLE_ANSWER } from '@rattlebell/contract/client.fixtures';
import { buildSpecVersionEntry } from '@rattlebell/contract/package-document.fixtures';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { EntryJudgment } from '../core/entry-judgment.ts';
import type { ManifestEntry } from '../core/manifest-text.ts';
import type { RegistryLookups } from '../registry/package-lookup.ts';
import type { MarkSchedule } from './mark-schedule.ts';

import { judgeSpecEntry, SPEC_HTTP } from '../core/judged-entries.fixtures.ts';
import { planEntry } from '../core/lookup-plan.ts';
import { readManifestText } from '../core/manifest-text.ts';
import { createRegistryLookups, FAILURE_AGE_MS } from '../registry/package-lookup.ts';
import { createMarkSchedule, DRAW_DELAY_MS } from './mark-schedule.ts';

const reading = readManifestText(`{ "dependencies": { "${SPEC_HTTP}": "^1.0.0" } }`);

const documentAnswer = buildJsonAnswer(200, {
  name: SPEC_HTTP,
  owner: 'acme',
  versions: [buildSpecVersionEntry('1.0.0')],
});
const notFoundAnswer = buildJsonAnswer(404, { code: 'not-found', message: 'No such package.', fix: 'Look.' });

// The judgment of every answer that holds a document, with the one mark newer.
const answeredJudgment = judgeSpecEntry({ range: '^1.0.0', versions: [{ version: '1.0.0' }, { version: '2.0.0' }] });

const judgeByLookup = async (lookups: RegistryLookups, entry: ManifestEntry): Promise<EntryJudgment> =>
{
  const plan = planEntry(reading, entry);

  if (plan.kind === 'settled')
  {
    return plan.judgment;
  }

  const answer = await lookups.lookUpEntry(plan.lookup);

  return answer.kind === 'answered' ? answeredJudgment : { kind: 'unjudged', reason: answer };
};

type SpecSchedule = {
  schedule: MarkSchedule;
  // The kinds of the marks of each draw, the oldest first.
  draws: string[][];
  countRequests: () => number;
};

// The schedule of one document with one entry, over the real lookups.
const setUpSchedule = (answers: FakeRegistryAnswer[]): SpecSchedule =>
{
  const registry = createFakeRegistry();
  const draws: string[][] = [];
  const lookups = createRegistryLookups({
    registryOrigin: 'https://registry.test',
    isLookupEnabled: true,
    fetch: registry.fetch,
    readClock: () => new Date(),
    writeLogLine: () => undefined,
  });

  registry.answerRoute(`GET /api/v1/packages/${SPEC_HTTP}/document`, answers);

  return {
    schedule: createMarkSchedule({
      judge: async (isCanceled) =>
      {
        const judged = await Promise.all(reading.entries.map(async (entry) =>
        {
          return { entry: entry, judgment: await judgeByLookup(lookups, entry) };
        }));

        return isCanceled() ? null : judged;
      },
      draw: (entries) =>
      {
        draws.push(entries.flatMap((entry) => entry.marks.map((mark) => mark.kind)));
      },
    }),
    draws: draws,
    countRequests: () => registry.requests.length,
  };
};

describe('createMarkSchedule', () =>
{
  beforeEach(() =>
  {
    vi.useFakeTimers();
  });

  afterEach(() =>
  {
    vi.useRealTimers();
  });

  it('draws the marks once the registry answers again, without a change of the document', async () =>
  {
    const spec = setUpSchedule([UNREACHABLE_ANSWER, UNREACHABLE_ANSWER, documentAnswer]);

    spec.schedule.scheduleDraw();
    await vi.advanceTimersByTimeAsync(DRAW_DELAY_MS);

    expect(spec.draws).toEqual([[]]);

    await vi.advanceTimersByTimeAsync(FAILURE_AGE_MS);

    expect(spec.draws).toEqual([[], []]);

    await vi.advanceTimersByTimeAsync(FAILURE_AGE_MS);

    expect(spec.draws).toEqual([[], [], ['newer']]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps the marks while the registry fails after an answer', async () =>
  {
    const spec = setUpSchedule([documentAnswer, UNREACHABLE_ANSWER]);

    spec.schedule.scheduleDraw();
    await vi.advanceTimersByTimeAsync(DRAW_DELAY_MS);
    // Past the age of the answer.
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
    spec.schedule.scheduleDraw();
    await vi.advanceTimersByTimeAsync(DRAW_DELAY_MS);

    expect(spec.countRequests()).toBe(2);
    expect(spec.draws).toEqual([['newer'], ['newer']]);
    expect(vi.getTimerCount()).toBe(1);

    spec.schedule.dispose();
  });

  it('asks once for a package the registry does not hold', async () =>
  {
    const spec = setUpSchedule([notFoundAnswer]);

    spec.schedule.scheduleDraw();
    await vi.advanceTimersByTimeAsync(DRAW_DELAY_MS + 2 * FAILURE_AGE_MS);

    expect(spec.countRequests()).toBe(1);
    expect(spec.draws).toEqual([[]]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('draws once for changes in quick succession, and in place of a draw that is due', async () =>
  {
    const spec = setUpSchedule([UNREACHABLE_ANSWER]);

    spec.schedule.scheduleDraw();
    await vi.advanceTimersByTimeAsync(DRAW_DELAY_MS - 1);
    spec.schedule.scheduleDraw();
    await vi.advanceTimersByTimeAsync(DRAW_DELAY_MS);

    expect(spec.draws).toHaveLength(1);

    spec.schedule.scheduleDraw();

    expect(vi.getTimerCount()).toBe(1);

    spec.schedule.dispose();
  });

  it('leaves no timer and draws nothing once disposed, before a draw, during it, and after a failure', async () =>
  {
    const waiting = setUpSchedule([UNREACHABLE_ANSWER]);

    waiting.schedule.scheduleDraw();
    waiting.schedule.dispose();

    expect(vi.getTimerCount()).toBe(0);

    const running = setUpSchedule([UNREACHABLE_ANSWER]);

    running.schedule.scheduleDraw();
    vi.advanceTimersByTime(DRAW_DELAY_MS);
    running.schedule.dispose();
    await vi.advanceTimersByTimeAsync(FAILURE_AGE_MS);

    expect(running.countRequests()).toBe(1);
    expect(running.draws).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);

    const failed = setUpSchedule([UNREACHABLE_ANSWER]);

    failed.schedule.scheduleDraw();
    await vi.advanceTimersByTimeAsync(DRAW_DELAY_MS);

    expect(vi.getTimerCount()).toBe(1);

    failed.schedule.dispose();

    expect(vi.getTimerCount()).toBe(0);
  });
});
