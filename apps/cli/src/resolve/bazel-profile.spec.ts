import { describe, expect, it } from 'vitest';

import { formatBazelPhaseTimes, parseBazelProfile } from './bazel-profile.ts';

const buildSpecEvent = (params: {
  category: string;
  startMs: number;
  durationMs: number;
}): unknown =>
{
  return {
    cat: params.category,
    name: 'spec',
    ph: 'X',
    ts: params.startMs * 1000,
    dur: params.durationMs * 1000,
    pid: 1,
    tid: 1,
  };
};

const formatSpecProfile = (traceEvents: unknown[]): string =>
{
  return JSON.stringify({ otherData: { bazel_version: 'release 9.3.1' }, traceEvents: traceEvents });
};

const launchEvent = buildSpecEvent({ category: 'build phase marker', startMs: -1000, durationMs: 1000 });

describe('parseBazelProfile', () =>
{
  it('splits the run into disjoint parts that add up to it, each overlap counted once and for the actions first', () =>
  {
    const text = formatSpecProfile([
      { name: 'thread_name', ph: 'M', pid: 1, tid: 1, args: { name: 'Main Thread' } },
      { name: 'Initialize command', cat: 'build phase marker', ph: 'i', ts: 0 },
      { name: 'CPU usage (Bazel)', ph: 'C', ts: 20_000_000, args: { cpu: '1' } },
      launchEvent,
      buildSpecEvent({ category: 'action processing', startMs: 5000, durationMs: 3000 }),
      buildSpecEvent({ category: 'action processing', startMs: 4000, durationMs: 2000 }),
      buildSpecEvent({ category: 'action processing', startMs: 4500, durationMs: 100 }),
      buildSpecEvent({ category: 'bazel module processing', startMs: 500, durationMs: 1000 }),
      buildSpecEvent({ category: 'Fetching repository', startMs: 1000, durationMs: 1000 }),
      buildSpecEvent({ category: 'Fetching repository', startMs: 3500, durationMs: 1000 }),
      buildSpecEvent({ category: 'general information', startMs: 0, durationMs: 10_000 }),
    ]);

    expect(parseBazelProfile(text)).toEqual({ launchMs: 1000, fetchMs: 2000, analysisMs: 4000, actionMs: 4000 });
  });

  it('answers no start for a run whose events begin after 0', () =>
  {
    const text = formatSpecProfile([
      buildSpecEvent({ category: 'action processing', startMs: 2000, durationMs: 1000 }),
      buildSpecEvent({ category: 'general information', startMs: 1000, durationMs: 1000 }),
    ]);

    expect(parseBazelProfile(text)).toEqual({ launchMs: 0, fetchMs: 0, analysisMs: 1000, actionMs: 1000 });
  });

  it('counts an action before 0 for the start alone', () =>
  {
    const text = formatSpecProfile([
      buildSpecEvent({ category: 'action processing', startMs: -2000, durationMs: 3000 }),
      buildSpecEvent({ category: 'Fetching repository', startMs: -5000, durationMs: 1000 }),
    ]);

    expect(parseBazelProfile(text)).toEqual({ launchMs: 5000, fetchMs: 0, analysisMs: 0, actionMs: 1000 });
  });

  it.each([
    { title: 'an empty text', text: '' },
    { title: 'a text cut in the middle', text: formatSpecProfile([launchEvent]).slice(0, -5) },
    { title: 'JSON that is no object', text: 'null' },
    { title: 'an object without events', text: '{"otherData":{}}' },
    { title: 'events that are no list', text: '{"traceEvents":{"ph":"X"}}' },
    { title: 'no complete event', text: formatSpecProfile([{ ph: 'M', name: 'thread_name' }, null, 7]) },
    { title: 'a time that is not finite', text: '{"traceEvents":[{"ph":"X","ts":1e999,"dur":1}]}' },
    { title: 'a time past every exact number', text: '{"traceEvents":[{"ph":"X","ts":0,"dur":1e300}]}' },
    { title: 'a negative duration', text: '{"traceEvents":[{"ph":"X","ts":0,"dur":-1}]}' },
    { title: 'times that are texts', text: '{"traceEvents":[{"ph":"X","ts":"0","dur":"1"}]}' },
  ])('answers null for $title', (testCase) =>
  {
    expect(parseBazelProfile(testCase.text)).toBeNull();
  });

  it('skips a broken event beside sound ones', () =>
  {
    const text = formatSpecProfile([
      launchEvent,
      { cat: 'action processing', ph: 'X', ts: 0, dur: 1e300 },
      { cat: 'action processing', ph: 'X', ts: 0 },
    ]);

    expect(parseBazelProfile(text)).toEqual({ launchMs: 1000, fetchMs: 0, analysisMs: 0, actionMs: 0 });
  });

  it('reads more events than a call takes arguments', () =>
  {
    const events = Array.from({ length: 200_000 }, () =>
    {
      return { ph: 'X', cat: 'action processing', ts: 0, dur: 1000 };
    });

    expect(parseBazelProfile(formatSpecProfile(events))).toEqual({
      launchMs: 0,
      fetchMs: 0,
      analysisMs: 0,
      actionMs: 1,
    });
  });
});

describe('formatBazelPhaseTimes', () =>
{
  it('names the whole run and each part in seconds with one decimal', () =>
  {
    expect(formatBazelPhaseTimes({ launchMs: 1320, fetchMs: 5240, analysisMs: 2610, actionMs: 28_230 })).toBe(
      'Bazel took 37.4 s: 1.3 s to start, 5.2 s for fetches, 2.6 s for the analysis, 28.2 s for the actions.',
    );
  });
});
