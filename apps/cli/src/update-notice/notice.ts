import type { Version } from '@rattlebell/contract/versions';
import type { UpdateCheck } from './rules.ts';

import { loadJsonFile, saveJsonFileInPrivateFolder } from '../lib/json-file.ts';
import { buildNextUpdateCheck, isUpdateCheckDue, npmDistTagsSchema, updateCheckSchema } from './rules.ts';

const NPM_DIST_TAGS_URL = 'https://registry.npmjs.org/-/package/rattlebell/dist-tags';

// Each source never throws or rejects: the notice is a side line that no command may fail by.
export type UpdateNoticeSources = {
  loadCheck: () => Promise<UpdateCheck | null>;
  saveCheck: (check: UpdateCheck) => Promise<void>;
  fetchLatestVersion: (signal: AbortSignal) => Promise<Version | null>;
  now: () => Date;
  // The command the notice names.
  updateCommand: string;
};

export const fetchNpmLatestVersion = async (params: {
  fetch: typeof fetch;
  signal: AbortSignal;
}): Promise<Version | null> =>
{
  try
  {
    const response = await params.fetch(NPM_DIST_TAGS_URL, { signal: params.signal });

    if (!response.ok)
    {
      return null;
    }

    const parsed = npmDistTagsSchema.safeParse(await response.json());

    return parsed.success ? parsed.data.latest : null;
  }
  catch
  {
    return null;
  }
};

export const createUpdateNoticeSources = (params: {
  checkFilePath: string;
  fetch: typeof fetch;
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
      // A check that is not kept costs one more request tomorrow, nothing a command should fail by.
      await saveJsonFileInPrivateFolder({ filePath: params.checkFilePath, value: check });
    },
    fetchLatestVersion: (signal) =>
    {
      return fetchNpmLatestVersion({ fetch: params.fetch, signal: signal });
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
  answer: Version | null;
};

const startUpdateRequest = (sources: UpdateNoticeSources): UpdateRequest =>
{
  const request: UpdateRequest = { startedAt: sources.now(), controller: new AbortController(), answer: null };

  void sources.fetchLatestVersion(request.controller.signal).then((answer) =>
  {
    request.answer = answer;
  });

  return request;
};

// The request runs beside the command; finish takes only an answer that arrived before it and waits on no network.
export const startUpdateNotice = async (params: {
  sources: UpdateNoticeSources;
  runningVersion: Version;
}): Promise<{ finish: () => Promise<string | null>; }> =>
{
  const kept = await params.sources.loadCheck();
  const request = isUpdateCheckDue(kept, params.sources.now()) ? startUpdateRequest(params.sources) : null;

  return {
    finish: async () =>
    {
      const answer = request?.answer ?? null;

      request?.controller.abort();

      const next = buildNextUpdateCheck({
        kept: kept,
        startedAt: request?.startedAt ?? null,
        answer: answer,
        now: params.sources.now(),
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
