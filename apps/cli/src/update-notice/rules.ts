import type { Version } from '@rattlebell/contract/versions';

import { z } from 'zod';

import { compareVersions, versionSchema } from '@rattlebell/contract/versions';

import { isEnvironmentSwitchOff } from '../lib/environment-switch.ts';

export const UPDATE_CHECK_FILE_NAME = 'update-check.json';

export const UPDATE_NOTICE_SWITCH = 'RATTLEBELL_UPDATE_NOTICE';

const UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

export const updateCheckSchema = z.strictObject({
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
}): boolean =>
{
  if (isEnvironmentSwitchOff(params.env, UPDATE_NOTICE_SWITCH))
  {
    return false;
  }

  // A shell sources the output of completion, so nothing of bell's own may reach it.
  return params.commandWords[0] !== 'completion';
};

const isDayPassedSince = (moment: string, now: Date): boolean =>
{
  return now.getTime() - Date.parse(moment) >= UPDATE_CHECK_INTERVAL_MS;
};

export const isUpdateCheckDue = (check: UpdateCheck | null, now: Date): boolean =>
{
  if (check === null)
  {
    return true;
  }

  return isDayPassedSince(check.checkedAt, now);
};

export const formatUpdateNotice = (params: {
  latestVersion: Version;
  runningVersion: Version;
  updateCommand: string;
}): string =>
{
  return `bell ${params.latestVersion} is out, this is ${params.runningVersion}. Update with: ${params.updateCommand}`;
};

const buildCheckedUpdateCheck = (params: {
  kept: UpdateCheck | null;
  startedAt: Date | null;
  answer: Version | null;
}): UpdateCheck | null =>
{
  if (params.startedAt === null)
  {
    return params.kept;
  }

  return {
    checkedAt: params.startedAt.toISOString(),
    latestVersion: params.answer ?? params.kept?.latestVersion ?? null,
    noticeShownAt: params.kept?.noticeShownAt ?? null,
  };
};

const isNoticeDue = (check: UpdateCheck, now: Date): boolean =>
{
  if (check.noticeShownAt === null)
  {
    return true;
  }

  return isDayPassedSince(check.noticeShownAt, now);
};

// A request counts as a check from its start, settled or not, so an unreachable registry is asked once a day at most.
export const buildNextUpdateCheck = (params: {
  kept: UpdateCheck | null;
  startedAt: Date | null;
  answer: Version | null;
  now: Date;
  runningVersion: Version;
  updateCommand: string;
}): { check: UpdateCheck | null; notice: string | null; } =>
{
  const check = buildCheckedUpdateCheck(params);

  if (check === null || check.latestVersion === null)
  {
    return { check: check, notice: null };
  }

  const newer = compareVersions(check.latestVersion, params.runningVersion) > 0;

  if (!newer || !isNoticeDue(check, params.now))
  {
    return { check: check, notice: null };
  }

  return {
    check: { ...check, noticeShownAt: params.now.toISOString() },
    notice: formatUpdateNotice({
      latestVersion: check.latestVersion,
      runningVersion: params.runningVersion,
      updateCommand: params.updateCommand,
    }),
  };
};
