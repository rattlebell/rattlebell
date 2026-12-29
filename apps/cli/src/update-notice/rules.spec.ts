import type { Version } from '@rattlebell/contract/versions';
import type { UpdateCheck } from './rules.ts';

import { describe, expect, it } from 'vitest';

import { versionSchema } from '@rattlebell/contract/versions';

import {
  askedVersionPace,
  besideCommandPace,
  buildNextUpdateCheck,
  isIntervalPassedSince,
  isUpdateNoticeWanted,
  npmDistTagsSchema,
  UPDATE_NOTICE_SWITCH,
} from './rules.ts';

const toVersion = (text: string): Version =>
{
  return versionSchema.parse(text);
};

const NOW = new Date('2026-12-21T12:00:00.000Z');
const JUST_UNDER_12_HOURS_AGO = '2026-12-21T00:00:00.001Z';
const HOURS_AGO_12 = '2026-12-21T00:00:00.000Z';
const HOUR_AGO = '2026-12-21T11:00:00.000Z';
const JUST_UNDER_AN_HOUR_AGO = '2026-12-21T11:00:00.001Z';
const HOUR_AHEAD = '2026-12-21T13:00:00.000Z';

const buildCheck = (latestVersion: string | null, noticeShownAt: string | null): UpdateCheck =>
{
  return {
    checkedAt: JUST_UNDER_12_HOURS_AGO,
    latestVersion: latestVersion === null ? null : toVersion(latestVersion),
    noticeShownAt: noticeShownAt,
  };
};

// The next check of a command of bell 0.3.0 that asked npm nothing, but for what a case states.
const buildSpecNextUpdateCheck = (
  params: Partial<Parameters<typeof buildNextUpdateCheck>[0]>,
): ReturnType<typeof buildNextUpdateCheck> =>
{
  return buildNextUpdateCheck({
    kept: null,
    checkedAt: null,
    answer: null,
    now: NOW,
    noticeIntervalMs: besideCommandPace.noticeIntervalMs,
    runningVersion: toVersion('0.3.0'),
    updateText: 'Update with: brew upgrade rattlebell',
    ...params,
  });
};

describe('isIntervalPassedSince', () =>
{
  const commandNotice = besideCommandPace.noticeIntervalMs;
  const commandRequest = besideCommandPace.requestIntervalMs;
  const versionRequest = askedVersionPace.requestIntervalMs;

  it.each([
    { what: 'the notice of a command', intervalMs: commandNotice, moment: null, passed: true },
    { what: 'the notice of a command', intervalMs: commandNotice, moment: HOURS_AGO_12, passed: true },
    { what: 'the notice of a command', intervalMs: commandNotice, moment: JUST_UNDER_12_HOURS_AGO, passed: false },
    { what: 'the notice of a command', intervalMs: commandNotice, moment: HOUR_AHEAD, passed: true },
    { what: 'the request of a command', intervalMs: commandRequest, moment: HOUR_AGO, passed: true },
    { what: 'the request of a command', intervalMs: commandRequest, moment: JUST_UNDER_AN_HOUR_AGO, passed: false },
    { what: 'the request of --version', intervalMs: versionRequest, moment: null, passed: true },
    { what: 'the request of --version', intervalMs: versionRequest, moment: NOW.toISOString(), passed: true },
    { what: 'the request of --version', intervalMs: versionRequest, moment: HOUR_AHEAD, passed: true },
  ])('answers $passed for $what since $moment', (testCase) =>
  {
    expect(isIntervalPassedSince({ moment: testCase.moment, now: NOW, intervalMs: testCase.intervalMs }))
      .toBe(testCase.passed);
  });
});

describe('isUpdateNoticeWanted', () =>
{
  it.each([
    { env: {}, commandWords: ['install'], isOffline: false, wanted: true },
    { env: { [UPDATE_NOTICE_SWITCH]: 'off' }, commandWords: ['install'], isOffline: false, wanted: false },
    { env: { [UPDATE_NOTICE_SWITCH]: 'OFF' }, commandWords: ['install'], isOffline: false, wanted: false },
    { env: { [UPDATE_NOTICE_SWITCH]: 'on' }, commandWords: ['install'], isOffline: false, wanted: true },
    { env: {}, commandWords: ['doctor'], isOffline: false, wanted: false },
    { env: {}, commandWords: ['completion', 'zsh'], isOffline: false, wanted: false },
    { env: {}, commandWords: ['install'], isOffline: true, wanted: false },
  ])('answers $wanted for $env, $commandWords, and offline $isOffline', ({ wanted, ...run }) =>
  {
    expect(isUpdateNoticeWanted(run)).toBe(wanted);
  });
});

describe('buildNextUpdateCheck', () =>
{
  it('shows the notice for a newer version and records when', () =>
  {
    expect(buildSpecNextUpdateCheck({ kept: buildCheck('0.4.0', null) })).toEqual({
      check: { ...buildCheck('0.4.0', NOW.toISOString()) },
      notice: 'bell 0.4.0 is out, this is 0.3.0. Update with: brew upgrade rattlebell',
    });
  });

  it('shows the notice to a running prerelease of the version before', () =>
  {
    const next = buildSpecNextUpdateCheck({
      kept: buildCheck('0.4.0', null),
      runningVersion: toVersion('0.4.0-rc.1'),
    });

    expect(next.notice).toBe('bell 0.4.0 is out, this is 0.4.0-rc.1. Update with: brew upgrade rattlebell');
  });

  it.each(['0.4.0', '0.5.0', '0.5.0-rc.1'])('shows no notice to running %s against 0.4.0', (running) =>
  {
    const kept = buildCheck('0.4.0', null);

    expect(buildSpecNextUpdateCheck({ kept: kept, runningVersion: toVersion(running) })).toEqual({
      check: kept,
      notice: null,
    });
  });

  it.each([
    { run: 'a command', pace: besideCommandPace, shownAt: HOURS_AGO_12 },
    { run: '--version', pace: askedVersionPace, shownAt: NOW.toISOString() },
  ])('shows the notice again to $run when it was shown at $shownAt, and records when', (testCase) =>
  {
    const next = buildSpecNextUpdateCheck({
      kept: buildCheck('0.4.0', testCase.shownAt),
      noticeIntervalMs: testCase.pace.noticeIntervalMs,
    });

    expect(next.notice).not.toBeNull();
    expect(next.check).toEqual(buildCheck('0.4.0', NOW.toISOString()));
  });

  it('shows no notice to a command within the interval', () =>
  {
    const kept = buildCheck('0.4.0', JUST_UNDER_12_HOURS_AGO);

    expect(buildSpecNextUpdateCheck({ kept: kept })).toEqual({ check: kept, notice: null });
  });

  it('takes the answer of a settled request with its start as checkedAt', () =>
  {
    const startedAt = new Date('2026-12-21T11:59:59.000Z');

    expect(buildSpecNextUpdateCheck({
      checkedAt: startedAt,
      answer: toVersion('0.2.1'),
      runningVersion: toVersion('0.2.1'),
    })).toEqual({
      check: { checkedAt: startedAt.toISOString(), latestVersion: '0.2.1', noticeShownAt: null },
      notice: null,
    });
  });

  it('records the start of a failed request and keeps the version known', () =>
  {
    const startedAt = new Date('2026-12-21T11:59:59.000Z');
    const keptNext = buildSpecNextUpdateCheck({
      kept: buildCheck('0.4.0', JUST_UNDER_12_HOURS_AGO),
      checkedAt: startedAt,
    });
    const firstNext = buildSpecNextUpdateCheck({ checkedAt: startedAt });

    expect(keptNext.check).toEqual({
      checkedAt: startedAt.toISOString(),
      latestVersion: '0.4.0',
      noticeShownAt: JUST_UNDER_12_HOURS_AGO,
    });
    expect(firstNext).toEqual({
      check: { checkedAt: startedAt.toISOString(), latestVersion: null, noticeShownAt: null },
      notice: null,
    });
  });

  it('answers no check when there is nothing to keep', () =>
  {
    expect(buildSpecNextUpdateCheck({})).toEqual({ check: null, notice: null });
  });
});

describe('npmDistTagsSchema', () =>
{
  it('parses the latest version of the npm answer', () =>
  {
    expect(npmDistTagsSchema.parse({ latest: '0.2.1', next: '0.3.0-rc.1' }).latest).toBe('0.2.1');
  });

  it.each([
    { answer: {} },
    { answer: { latest: 'v0.2.1' } },
    { answer: 'latest' },
    { answer: null },
  ])('refuses $answer', (testCase) =>
  {
    expect(npmDistTagsSchema.safeParse(testCase.answer).success).toBe(false);
  });
});
