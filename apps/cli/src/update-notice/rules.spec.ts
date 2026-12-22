import type { Version } from '@rattlebell/contract/versions';
import type { UpdateCheck } from './rules.ts';

import { describe, expect, it } from 'vitest';

import { versionSchema } from '@rattlebell/contract/versions';

import {
  buildNextUpdateCheck,
  isUpdateCheckDue,
  isUpdateNoticeWanted,
  npmDistTagsSchema,
  UPDATE_NOTICE_SWITCH,
} from './rules.ts';

const toVersion = (text: string): Version =>
{
  return versionSchema.parse(text);
};

const NOW = new Date('2026-12-21T12:00:00.000Z');
const UPDATE_COMMAND = 'brew upgrade rattlebell';
const HOURS_AGO_23 = '2026-12-20T13:00:00.000Z';
const HOURS_AGO_24 = '2026-12-20T12:00:00.000Z';

const buildCheck = (latestVersion: string | null, noticeShownAt: string | null): UpdateCheck =>
{
  return {
    checkedAt: HOURS_AGO_23,
    latestVersion: latestVersion === null ? null : toVersion(latestVersion),
    noticeShownAt: noticeShownAt,
  };
};

describe('isUpdateCheckDue', () =>
{
  it('is due with no check and once a day passed', () =>
  {
    expect(isUpdateCheckDue(null, NOW)).toBe(true);
    expect(isUpdateCheckDue({ ...buildCheck(null, null), checkedAt: HOURS_AGO_24 }, NOW)).toBe(true);
    expect(isUpdateCheckDue(buildCheck(null, null), NOW)).toBe(false);
  });
});

describe('isUpdateNoticeWanted', () =>
{
  it.each([
    { env: {}, commandWords: ['install'], wanted: true },
    { env: { [UPDATE_NOTICE_SWITCH]: 'off' }, commandWords: ['install'], wanted: false },
    { env: { [UPDATE_NOTICE_SWITCH]: 'OFF' }, commandWords: ['install'], wanted: false },
    { env: { [UPDATE_NOTICE_SWITCH]: 'on' }, commandWords: ['install'], wanted: true },
    { env: {}, commandWords: ['completion', 'zsh'], wanted: false },
  ])('answers $wanted for $env and $commandWords', (testCase) =>
  {
    expect(isUpdateNoticeWanted({ env: testCase.env, commandWords: testCase.commandWords })).toBe(testCase.wanted);
  });
});

describe('buildNextUpdateCheck', () =>
{
  it('shows the notice for a newer version and records when', () =>
  {
    expect(buildNextUpdateCheck({
      kept: buildCheck('0.4.0', null),
      startedAt: null,
      answer: null,
      now: NOW,
      runningVersion: toVersion('0.3.0'),
      updateCommand: UPDATE_COMMAND,
    })).toEqual({
      check: { ...buildCheck('0.4.0', NOW.toISOString()) },
      notice: 'bell 0.4.0 is out, this is 0.3.0. Update with: brew upgrade rattlebell',
    });
  });

  it('shows the notice to a running prerelease of the version before', () =>
  {
    const next = buildNextUpdateCheck({
      kept: buildCheck('0.4.0', null),
      startedAt: null,
      answer: null,
      now: NOW,
      runningVersion: toVersion('0.4.0-rc.1'),
      updateCommand: UPDATE_COMMAND,
    });

    expect(next.notice).toBe('bell 0.4.0 is out, this is 0.4.0-rc.1. Update with: brew upgrade rattlebell');
  });

  it.each(['0.4.0', '0.5.0', '0.5.0-rc.1'])('shows no notice to running %s against 0.4.0', (running) =>
  {
    const kept = buildCheck('0.4.0', null);

    expect(buildNextUpdateCheck({
      kept: kept,
      startedAt: null,
      answer: null,
      now: NOW,
      runningVersion: toVersion(running),
      updateCommand: UPDATE_COMMAND,
    })).toEqual({ check: kept, notice: null });
  });

  it('shows the notice once a day', () =>
  {
    const shownRecently = buildNextUpdateCheck({
      kept: buildCheck('0.4.0', HOURS_AGO_23),
      startedAt: null,
      answer: null,
      now: NOW,
      runningVersion: toVersion('0.3.0'),
      updateCommand: UPDATE_COMMAND,
    });
    const shownDayAgo = buildNextUpdateCheck({
      kept: buildCheck('0.4.0', HOURS_AGO_24),
      startedAt: null,
      answer: null,
      now: NOW,
      runningVersion: toVersion('0.3.0'),
      updateCommand: UPDATE_COMMAND,
    });

    expect(shownRecently.notice).toBeNull();
    expect(shownDayAgo.notice).not.toBeNull();
  });

  it('takes the answer of a settled request with its start as checkedAt', () =>
  {
    const startedAt = new Date('2026-12-21T11:59:59.000Z');

    expect(buildNextUpdateCheck({
      kept: null,
      startedAt: startedAt,
      answer: toVersion('0.2.1'),
      now: NOW,
      runningVersion: toVersion('0.2.1'),
      updateCommand: UPDATE_COMMAND,
    })).toEqual({
      check: { checkedAt: startedAt.toISOString(), latestVersion: '0.2.1', noticeShownAt: null },
      notice: null,
    });
  });

  it('records the start of a pending or failed request and keeps the version known', () =>
  {
    const startedAt = new Date('2026-12-21T11:59:59.000Z');
    const keptNext = buildNextUpdateCheck({
      kept: buildCheck('0.4.0', HOURS_AGO_23),
      startedAt: startedAt,
      answer: null,
      now: NOW,
      runningVersion: toVersion('0.3.0'),
      updateCommand: UPDATE_COMMAND,
    });
    const firstNext = buildNextUpdateCheck({
      kept: null,
      startedAt: startedAt,
      answer: null,
      now: NOW,
      runningVersion: toVersion('0.3.0'),
      updateCommand: UPDATE_COMMAND,
    });

    expect(keptNext.check).toEqual({
      checkedAt: startedAt.toISOString(),
      latestVersion: '0.4.0',
      noticeShownAt: HOURS_AGO_23,
    });
    expect(firstNext).toEqual({
      check: { checkedAt: startedAt.toISOString(), latestVersion: null, noticeShownAt: null },
      notice: null,
    });
  });

  it('answers no check when there is nothing to keep', () =>
  {
    expect(buildNextUpdateCheck({
      kept: null,
      startedAt: null,
      answer: null,
      now: NOW,
      runningVersion: toVersion('0.3.0'),
      updateCommand: UPDATE_COMMAND,
    })).toEqual({ check: null, notice: null });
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
