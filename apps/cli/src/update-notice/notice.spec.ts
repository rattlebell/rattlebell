import type { IncomingMessage, RequestListener } from 'node:http';

import type { Version } from '@rattlebell/contract/versions';

import type { FakeUpdateNoticeSources } from '../testing/update-notice-sources.ts';
import type { ProgramCommand, UpdateNoticeSources } from './notice.ts';
import type { UpdateCheck, UpdateCheckPace } from './rules.ts';

import { rmdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { startLoopbackServer } from '@rattlebell/child-process/loopback-server.fixtures';
import { versionSchema } from '@rattlebell/contract/versions';

import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { buildFakeUpdateNoticeSources } from '../testing/update-notice-sources.ts';
import { createUpdateNoticeSources, startUpdateNotice } from './notice.ts';
import { askedVersionPace, besideCommandPace, UPDATE_CHECK_FILE_NAME } from './rules.ts';

const NOW = new Date('2026-12-21T12:00:00.000Z');
const RUNNING_VERSION = versionSchema.parse('0.3.0');
const LATEST_VERSION = versionSchema.parse('0.4.0');
const NOTICE = 'bell 0.4.0 is out, this is 0.3.0. Update with: brew upgrade rattlebell';

const unknownCheck: UpdateCheck = {
  checkedAt: NOW.toISOString(),
  latestVersion: null,
  noticeShownAt: null,
};
const shownCheck: UpdateCheck = {
  checkedAt: NOW.toISOString(),
  latestVersion: LATEST_VERSION,
  noticeShownAt: NOW.toISOString(),
};
const dueCheck: UpdateCheck = {
  checkedAt: '2026-12-19T12:00:00.000Z',
  latestVersion: LATEST_VERSION,
  noticeShownAt: null,
};

const answerNever = (): Promise<null> =>
{
  return new Promise(() =>
  {});
};

const answerAfter = (delayMs: number): Promise<Version> =>
{
  return new Promise((resolve) =>
  {
    setTimeout(() =>
    {
      resolve(LATEST_VERSION);
    }, delayMs);
  });
};

describe('startUpdateNotice', () =>
{
  beforeEach(() =>
  {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });

  afterEach(() =>
  {
    vi.useRealTimers();
  });

  const startSpecNotice = async (params: {
    kept: UpdateCheck | null;
    answer: Promise<Version | null>;
    pace: UpdateCheckPace;
  }): Promise<FakeUpdateNoticeSources & { finish: () => Promise<string | null>; }> =>
  {
    const fake = buildFakeUpdateNoticeSources({ kept: params.kept, answer: params.answer, now: NOW });
    const notice = await startUpdateNotice({
      sources: fake.sources,
      pace: params.pace,
      runningVersion: RUNNING_VERSION,
      updateText: 'Update with: brew upgrade rattlebell',
    });

    return { ...fake, finish: notice.finish };
  };

  it('keeps an answer that arrived before finish and shows its line', async () =>
  {
    const fake = await startSpecNotice({
      kept: null,
      answer: Promise.resolve(LATEST_VERSION),
      pace: besideCommandPace,
    });

    expect(await fake.finish()).toBe(NOTICE);
    expect(fake.saved).toEqual([shownCheck]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('counts a request that failed by itself as a check, so the next command asks nothing', async () =>
  {
    const fake = await startSpecNotice({ kept: null, answer: Promise.resolve(null), pace: besideCommandPace });

    expect(await fake.finish()).toBeNull();
    expect(fake.saved).toEqual([unknownCheck]);
  });

  it('keeps nothing of an aborted request, so the next command asks again', async () =>
  {
    const fake = await startSpecNotice({ kept: null, answer: answerNever(), pace: besideCommandPace });
    const finishing = fake.finish();

    await vi.advanceTimersByTimeAsync(1);

    expect(await finishing).toBeNull();
    expect(fake.requests).toEqual([expect.objectContaining({ aborted: true })]);
    expect(fake.saved).toEqual([]);
  });

  it('aborts a request pending at finish without a wait and shows the line of the kept check', async () =>
  {
    const fake = await startSpecNotice({ kept: dueCheck, answer: answerAfter(50), pace: besideCommandPace });
    const finishing = fake.finish();

    await vi.advanceTimersByTimeAsync(1);

    expect(await finishing).toBe(NOTICE);
    expect(fake.requests).toEqual([expect.objectContaining({ aborted: true })]);
    expect(fake.saved).toEqual([{ ...dueCheck, noticeShownAt: NOW.toISOString() }]);
  });

  it('starts no request and saves nothing when the check is fresh and the notice shown', async () =>
  {
    const fake = await startSpecNotice({ kept: shownCheck, answer: answerNever(), pace: besideCommandPace });

    expect(await fake.finish()).toBeNull();
    expect(fake.requests).toEqual([]);
    expect(fake.saved).toEqual([]);
  });

  it('asks for --version with a fresh check and waits for an answer within the bound', async () =>
  {
    const fake = await startSpecNotice({
      kept: unknownCheck,
      answer: answerAfter(askedVersionPace.answerWaitMs - 1),
      pace: askedVersionPace,
    });
    const finishing = fake.finish();

    await vi.advanceTimersByTimeAsync(askedVersionPace.answerWaitMs - 1);

    expect(await finishing).toBe(NOTICE);
    expect(fake.saved).toEqual([shownCheck]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('ends the wait of --version at the bound and names the kept version again', async () =>
  {
    const fake = await startSpecNotice({ kept: shownCheck, answer: answerNever(), pace: askedVersionPace });
    const finishing = fake.finish();

    await vi.advanceTimersByTimeAsync(askedVersionPace.answerWaitMs);

    expect(await finishing).toBe(NOTICE);
    expect(fake.requests).toEqual([expect.objectContaining({ aborted: true })]);
    expect(fake.saved).toEqual([shownCheck]);
  });
});

describe('createUpdateNoticeSources', () =>
{
  // The flag starts a .ts file on the lowest Node.js the CLI takes too.
  const SPEC_PROGRAM_COMMAND: ProgramCommand = [
    process.execPath,
    '--experimental-strip-types',
    join(import.meta.dirname, '../bell.ts'),
  ];

  const buildSpecFileSources = (checkFilePath: string): UpdateNoticeSources =>
  {
    return createUpdateNoticeSources({
      checkFilePath: checkFilePath,
      distTagsUrl: 'http://127.0.0.1/',
      env: {},
      programCommand: SPEC_PROGRAM_COMMAND,
    });
  };

  const startSpecNpm = async (answerRequest: RequestListener): Promise<UpdateNoticeSources> =>
  {
    return createUpdateNoticeSources({
      checkFilePath: '',
      distTagsUrl: await startLoopbackServer(answerRequest),
      env: {
        RATTLEBELL_TOKEN: 'spec-token',
        // Fails the request of a process that got a variable of bell.
        NODE_OPTIONS: '--import=data:text/javascript,if(process.env.RATTLEBELL_TOKEN)process.exit(1)',
      },
      programCommand: SPEC_PROGRAM_COMMAND,
    });
  };

  it('loads no check from a missing or damaged file', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const damagedPath = join(folderPath, 'damaged.json');

    await writeFile(damagedPath, '{ "checkedAt": ');

    expect(await buildSpecFileSources(join(folderPath, UPDATE_CHECK_FILE_NAME)).loadCheck()).toBeNull();
    expect(await buildSpecFileSources(damagedPath).loadCheck()).toBeNull();
  });

  it('saves a check into a new folder and loads it back', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const sources = buildSpecFileSources(join(folderPath, 'bell', UPDATE_CHECK_FILE_NAME));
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

    const sources = buildSpecFileSources(join(plainPath, UPDATE_CHECK_FILE_NAME));

    await expect(sources.saveCheck({ checkedAt: NOW.toISOString(), latestVersion: null, noticeShownAt: null }))
      .resolves.toBeUndefined();
  });

  it.each<{ title: string; status: number; body: string; version: string | null; }>([
    { title: 'the version of a good answer', status: 200, body: '{ "latest": "0.4.0" }', version: '0.4.0' },
    { title: 'null for a tag that is no version', status: 200, body: '{ "latest": "newest" }', version: null },
    { title: 'null for a body that is no JSON', status: 200, body: '<html></html>', version: null },
    { title: 'null for an error status', status: 500, body: '{ "latest": "0.4.0" }', version: null },
  ])('answers $title', async (testCase) =>
  {
    const sources = await startSpecNpm((_request, response) =>
    {
      response.writeHead(testCase.status).end(testCase.body);
    });

    expect(await sources.fetchLatestVersion(new AbortController().signal)).toBe(testCase.version);
  });

  it('answers null when the connection breaks', async () =>
  {
    const sources = await startSpecNpm((request) =>
    {
      request.socket.destroy();
    });

    expect(await sources.fetchLatestVersion(new AbortController().signal)).toBeNull();
  });

  // Windows removes no folder a process works in.
  it.skipIf(process.platform === 'win32')('answers the version from a working folder that was removed', async () =>
  {
    const sources = await startSpecNpm((_request, response) =>
    {
      response.writeHead(200).end('{ "latest": "0.4.0" }');
    });
    const workingFolderPath = process.cwd();

    onTestFinished(() =>
    {
      process.chdir(workingFolderPath);
    });

    const removedFolderPath = await createTemporaryFolder();

    process.chdir(removedFolderPath);
    await rmdir(removedFolderPath);

    expect(await sources.fetchLatestVersion(new AbortController().signal)).toBe(LATEST_VERSION);
  });

  it('answers null on an abort and ends the request with it', async () =>
  {
    const received = Promise.withResolvers<IncomingMessage>();
    const sources = await startSpecNpm((request) =>
    {
      received.resolve(request);
    });
    const controller = new AbortController();
    const answer = sources.fetchLatestVersion(controller.signal);
    const request = await received.promise;
    // Not through once, which throws for the reset that ends the connection of a killed process on Windows.
    const closing = new Promise((resolve) =>
    {
      request.socket.on('close', resolve);
    });

    controller.abort();

    expect(await answer).toBeNull();
    await closing;
  });
});
