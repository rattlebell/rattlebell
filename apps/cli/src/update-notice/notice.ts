import type { Version } from '@rattlebell/contract/versions';
import type { UpdateCheck, UpdateCheckPace } from './rules.ts';

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { buildChildProcessEnv } from '@rattlebell/child-process/child-process';

import { loadJsonFile, saveJsonFileInPrivateFolder } from '../lib/json-file.ts';
import { buildNextUpdateCheck, isIntervalPassedSince, npmDistTagsSchema, updateCheckSchema } from './rules.ts';

export const NPM_DIST_TAGS_URL = 'https://registry.npmjs.org/-/package/rattlebell/dist-tags';

// Each source never throws or rejects: the notice is a side line that no command may fail by.
export type UpdateNoticeSources = {
  loadCheck: () => Promise<UpdateCheck | null>;
  saveCheck: (check: UpdateCheck) => Promise<void>;
  // Answers null at once when the signal aborts, and leaves nothing behind that holds the process.
  fetchLatestVersion: (signal: AbortSignal) => Promise<Version | null>;
  now: () => Date;
  // The command the notice names.
  updateCommand: string;
};

const runFile = promisify(execFile);

// Prints nothing for an error status. The timeout ends a request whose bell is gone. CommonJS, because Node starts no
// module from the command line in a working folder that was removed.
const PRINT_ANSWER_SCRIPT = `
fetch(process.argv[1], { signal: AbortSignal.timeout(10_000) }).then(async (response) =>
{
  if (response.ok)
  {
    process.stdout.write(await response.text());
  }
});
`;

// Asks in a process of its own, because only the end of a process ends a DNS lookup that gets no answer: in the
// process of bell it holds even process.exit for about 10 seconds. Not through runChildProcess, which takes Ctrl+C
// from bell while its child runs.
export const fetchNpmLatestVersion = async (params: {
  distTagsUrl: string;
  env: Record<string, string>;
  signal: AbortSignal;
}): Promise<Version | null> =>
{
  try
  {
    const child = await runFile(
      process.execPath,
      ['--input-type=commonjs', '--eval', PRINT_ANSWER_SCRIPT, params.distTagsUrl],
      { env: buildChildProcessEnv(params.env), signal: params.signal },
    );
    const parsed = npmDistTagsSchema.safeParse(JSON.parse(child.stdout));

    return parsed.success ? parsed.data.latest : null;
  }
  catch
  {
    return null;
  }
};

export const createUpdateNoticeSources = (params: {
  checkFilePath: string;
  distTagsUrl: string;
  env: Record<string, string>;
  updateCommand: string;
}): UpdateNoticeSources =>
{
  return {
    loadCheck: async () =>
    {
      const outcome = await loadJsonFile({ filePath: params.checkFilePath, schema: updateCheckSchema });

      return outcome.kind === 'parsed' ? outcome.value : null;
    },
    saveCheck: async (check) =>
    {
      // A check that is not kept costs one more request at the next command, nothing a command should fail by.
      await saveJsonFileInPrivateFolder({ filePath: params.checkFilePath, value: check });
    },
    fetchLatestVersion: (signal) =>
    {
      return fetchNpmLatestVersion({ distTagsUrl: params.distTagsUrl, env: params.env, signal: signal });
    },
    now: () =>
    {
      return new Date();
    },
    updateCommand: params.updateCommand,
  };
};

type UpdateRequest = {
  startedAt: Date;
  controller: AbortController;
  answer: Promise<Version | null>;
};

const startUpdateRequest = (sources: UpdateNoticeSources): UpdateRequest =>
{
  const controller = new AbortController();

  return {
    startedAt: sources.now(),
    controller: controller,
    answer: sources.fetchLatestVersion(controller.signal),
  };
};

type SettledRequest = {
  // The start of the request; null where bell aborted it before an answer came.
  checkedAt: Date | null;
  answer: Version | null;
};

const waitForAnswer = async (request: UpdateRequest, waitMs: number): Promise<SettledRequest> =>
{
  const timer = setTimeout(() =>
  {
    request.controller.abort();
  }, waitMs);
  const answer = await request.answer;

  clearTimeout(timer);

  const isAborted = answer === null && request.controller.signal.aborted;

  return { checkedAt: isAborted ? null : request.startedAt, answer: answer };
};

// The request runs beside the command; finish waits for its answer as long as the pace says, then aborts it.
export const startUpdateNotice = async (params: {
  sources: UpdateNoticeSources;
  pace: UpdateCheckPace;
  runningVersion: Version;
}): Promise<{ finish: () => Promise<string | null>; }> =>
{
  const kept = await params.sources.loadCheck();
  const requestDue = isIntervalPassedSince({
    moment: kept?.checkedAt ?? null,
    now: params.sources.now(),
    intervalMs: params.pace.requestIntervalMs,
  });
  const request = requestDue ? startUpdateRequest(params.sources) : null;

  return {
    finish: async () =>
    {
      const settled = request === null ? null : await waitForAnswer(request, params.pace.answerWaitMs);
      const next = buildNextUpdateCheck({
        kept: kept,
        checkedAt: settled?.checkedAt ?? null,
        answer: settled?.answer ?? null,
        now: params.sources.now(),
        noticeIntervalMs: params.pace.noticeIntervalMs,
        runningVersion: params.runningVersion,
        updateCommand: params.sources.updateCommand,
      });

      if (next.check !== null && next.check !== kept)
      {
        await params.sources.saveCheck(next.check);
      }

      return next.notice;
    },
  };
};
