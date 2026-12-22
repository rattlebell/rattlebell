import type { Version } from '@rattlebell/contract/versions';
import type { UpdateNoticeSources } from './notice.ts';
import type { UpdateCheck } from './rules.ts';

import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { versionSchema } from '@rattlebell/contract/versions';

import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { createUpdateNoticeSources, startUpdateNotice } from './notice.ts';
import { UPDATE_CHECK_FILE_NAME } from './rules.ts';

const NOW = new Date('2026-12-21T12:00:00.000Z');
const RUNNING_VERSION = versionSchema.parse('0.3.0');
const LATEST_VERSION = versionSchema.parse('0.4.0');
const UPDATE_COMMAND = 'brew upgrade rattlebell';
const NOTICE = 'bell 0.4.0 is out, this is 0.3.0. Update with: brew upgrade rattlebell';

const buildFakeSources = (params: {
  kept: UpdateCheck | null;
  fetchLatestVersion: (signal: AbortSignal) => Promise<Version | null>;
}): { sources: UpdateNoticeSources; saved: UpdateCheck[]; } =>
{
  const saved: UpdateCheck[] = [];
  const sources: UpdateNoticeSources = {
    loadCheck: () =>
    {
      return Promise.resolve(params.kept);
    },
    saveCheck: (check) =>
    {
      saved.push(check);

      return Promise.resolve();
    },
    fetchLatestVersion: params.fetchLatestVersion,
    now: () =>
    {
      return NOW;
    },
    updateCommand: UPDATE_COMMAND,
  };

  return { sources: sources, saved: saved };
};

describe('startUpdateNotice', () =>
{
  it('keeps an answer that arrived before finish and shows its line', async () =>
  {
    const fake = buildFakeSources({
      kept: null,
      fetchLatestVersion: () =>
      {
        return Promise.resolve(LATEST_VERSION);
      },
    });
    const notice = await startUpdateNotice({ sources: fake.sources, runningVersion: RUNNING_VERSION });

    await new Promise((resolve) =>
    {
      setImmediate(resolve);
    });

    expect(await notice.finish()).toBe(NOTICE);
    expect(fake.saved).toEqual([
      { checkedAt: NOW.toISOString(), latestVersion: '0.4.0', noticeShownAt: NOW.toISOString() },
    ]);
  });

  it('aborts a request pending at finish and shows the line of the kept check', async () =>
  {
    let requestSignal: AbortSignal | null = null;
    const fake = buildFakeSources({
      kept: { checkedAt: '2026-12-19T12:00:00.000Z', latestVersion: LATEST_VERSION, noticeShownAt: null },
      fetchLatestVersion: (signal) =>
      {
        requestSignal = signal;

        return new Promise(() =>
        {});
      },
    });
    const notice = await startUpdateNotice({ sources: fake.sources, runningVersion: RUNNING_VERSION });

    expect(await notice.finish()).toBe(NOTICE);
    expect(requestSignal).toHaveProperty('aborted', true);
    expect(fake.saved).toEqual([
      { checkedAt: NOW.toISOString(), latestVersion: '0.4.0', noticeShownAt: NOW.toISOString() },
    ]);
  });

  it('starts no request and saves nothing when the check is fresh and the notice shown', async () =>
  {
    let requested = false;
    const fake = buildFakeSources({
      kept: { checkedAt: NOW.toISOString(), latestVersion: LATEST_VERSION, noticeShownAt: NOW.toISOString() },
      fetchLatestVersion: () =>
      {
        requested = true;

        return Promise.resolve(null);
      },
    });
    const notice = await startUpdateNotice({ sources: fake.sources, runningVersion: RUNNING_VERSION });

    expect(await notice.finish()).toBeNull();
    expect(requested).toBe(false);
    expect(fake.saved).toEqual([]);
  });
});

describe('createUpdateNoticeSources', () =>
{
  const failingFetch: typeof fetch = () =>
  {
    return Promise.reject(new TypeError('fetch failed'));
  };

  const createSpecSources = (checkFilePath: string, fetchAnswer: typeof fetch): UpdateNoticeSources =>
  {
    return createUpdateNoticeSources({
      checkFilePath: checkFilePath,
      fetch: fetchAnswer,
      updateCommand: UPDATE_COMMAND,
    });
  };

  it('loads no check from a missing or damaged file', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const damagedPath = join(folderPath, 'damaged.json');

    await writeFile(damagedPath, '{ "checkedAt": ');

    expect(await createSpecSources(join(folderPath, UPDATE_CHECK_FILE_NAME), failingFetch).loadCheck()).toBeNull();
    expect(await createSpecSources(damagedPath, failingFetch).loadCheck()).toBeNull();
  });

  it('saves a check into a new folder and loads it back', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const sources = createSpecSources(join(folderPath, 'bell', UPDATE_CHECK_FILE_NAME), failingFetch);
    const check: UpdateCheck = { checkedAt: NOW.toISOString(), latestVersion: LATEST_VERSION, noticeShownAt: null };

    await sources.saveCheck(check);

    expect(await sources.loadCheck()).toEqual(check);
  });

  // A file where the folder should be fails the save for root too, which a folder without write permission does not.
  it('ignores a failed save to an unwritable path', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const plainPath = join(folderPath, 'plain');

    await writeFile(plainPath, '');

    const sources = createSpecSources(join(plainPath, UPDATE_CHECK_FILE_NAME), failingFetch);

    await expect(sources.saveCheck({ checkedAt: NOW.toISOString(), latestVersion: null, noticeShownAt: null }))
      .resolves.toBeUndefined();
  });

  it('answers the latest version of npm, and null for a failed or unparsable answer', async () =>
  {
    const answeringFetch: typeof fetch = () =>
    {
      return Promise.resolve(Response.json({ latest: '0.4.0' }));
    };
    const unparsableFetch: typeof fetch = () =>
    {
      return Promise.resolve(Response.json({ latest: 'newest' }));
    };
    const signal = new AbortController().signal;

    expect(await createSpecSources('', answeringFetch).fetchLatestVersion(signal)).toBe('0.4.0');
    expect(await createSpecSources('', unparsableFetch).fetchLatestVersion(signal)).toBeNull();
    expect(await createSpecSources('', failingFetch).fetchLatestVersion(signal)).toBeNull();
  });
});
