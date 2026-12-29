import type { Version } from '@rattlebell/contract/versions';

import { z } from 'zod';

import { compareVersions, versionSchema } from '@rattlebell/contract/versions';

import { isEnvironmentSwitchOff } from '../lib/environment-switch.ts';

export const UPDATE_CHECK_FILE_NAME = 'update-check.json';

export const UPDATE_NOTICE_SWITCH = 'RATTLEBELL_UPDATE_NOTICE';

const HOUR_MS = 60 * 60 * 1000;

export type UpdateCheckPace = {
  // The least time between two requests.
  requestIntervalMs: number;
  // The least time between two lines of the notice.
  noticeIntervalMs: number;
  // How long the end of the run waits for an answer still under way.
  answerWaitMs: number;
};

export const besideCommandPace: UpdateCheckPace = {
  requestIntervalMs: HOUR_MS,
  noticeIntervalMs: 12 * HOUR_MS,
  answerWaitMs: 0,
};

// The pace of a run that asks for the version.
export const askedVersionPace: UpdateCheckPace = { requestIntervalMs: 0, noticeIntervalMs: 0, answerWaitMs: 2000 };

export const updateCheckSchema = z.strictObject({
  // The start of the last request that settled by itself.
  checkedAt: z.iso.datetime(),
  latestVersion: versionSchema.nullable(),
  noticeShownAt: z.iso.datetime().nullable(),
});

export type UpdateCheck = z.infer<typeof updateCheckSchema>;

// The answer of the npm registry to GET /-/package/rattlebell/dist-tags; other tags than latest pass unread.
export const npmDistTagsSchema = z.looseObject({ latest: versionSchema });

export const isUpdateNoticeWanted = (params: {
  env: Record<string, string>;
  commandWords: string[];
  isOffline: boolean;
}): boolean =>
{
  if (params.isOffline || isEnvironmentSwitchOff(params.env, UPDATE_NOTICE_SWITCH))
  {
    return false;
  }

  const [commandName = ''] = params.commandWords;

  // A shell sources the output of completion, so nothing of bell's own may reach it. doctor works offline and writes no
  // file, not even the one of this check.
  return !['completion', 'doctor'].includes(commandName);
};

export const isIntervalPassedSince = (params: {
  // Null for never.
  moment: string | null;
  now: Date;
  intervalMs: number;
}): boolean =>
{
  if (params.moment === null)
  {
    return true;
  }

  const elapsedMs = params.now.getTime() - Date.parse(params.moment);

  // A clock set back leaves a moment in the future, which would stop the request and the notice until it comes.
  return elapsedMs < 0 || elapsedMs >= params.intervalMs;
};

export const formatUpdateNotice = (params: {
  latestVersion: Version;
  runningVersion: Version;
  updateText: string;
}): string =>
{
  return `bell ${params.latestVersion} is out, this is ${params.runningVersion}. ${params.updateText}`;
};

const buildCheckedUpdateCheck = (params: {
  kept: UpdateCheck | null;
  checkedAt: Date | null;
  answer: Version | null;
}): UpdateCheck | null =>
{
  if (params.checkedAt === null)
  {
    return params.kept;
  }

  return {
    checkedAt: params.checkedAt.toISOString(),
    latestVersion: params.answer ?? params.kept?.latestVersion ?? null,
    noticeShownAt: params.kept?.noticeShownAt ?? null,
  };
};

// A request that settles by itself counts as a check from its start, answered or not, so commands ask an unreachable
// registry once per interval at most.
export const buildNextUpdateCheck = (params: {
  kept: UpdateCheck | null;
  // null where no request ran, or bell aborted the one that did: the next command then asks again.
  checkedAt: Date | null;
  answer: Version | null;
  now: Date;
  noticeIntervalMs: number;
  runningVersion: Version;
  updateText: string;
}): { check: UpdateCheck | null; notice: string | null; } =>
{
  const check = buildCheckedUpdateCheck(params);

  if (check === null || check.latestVersion === null)
  {
    return { check: check, notice: null };
  }

  const newer = compareVersions(check.latestVersion, params.runningVersion) > 0;
  const noticeDue = isIntervalPassedSince({
    moment: check.noticeShownAt,
    now: params.now,
    intervalMs: params.noticeIntervalMs,
  });

  if (!newer || !noticeDue)
  {
    return { check: check, notice: null };
  }

  return {
    check: { ...check, noticeShownAt: params.now.toISOString() },
    notice: formatUpdateNotice({
      latestVersion: check.latestVersion,
      runningVersion: params.runningVersion,
      updateText: params.updateText,
    }),
  };
};
