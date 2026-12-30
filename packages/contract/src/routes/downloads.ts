import { z } from 'zod';

import { packageNameSchema } from '../names.ts';
import { utcDaySchema } from '../utc-days.ts';
import { versionSchema } from '../versions.ts';

import type { RouteGroup } from './entry.ts';

export const downloadCountSchema = z.number().int().min(0);

const dailyDownloadsSchema = z.object({
  day: utcDaySchema,
  downloads: downloadCountSchema,
});

// The downloads by version; a version without one is absent.
const versionDownloadCountsSchema = z.record(versionSchema, downloadCountSchema);

const packageDownloadsSchema = z.object({
  // The downloads of the current UTC day and the days before it, DOWNLOADS_WEEKLY_WINDOW_DAYS in all.
  weeklyDownloads: downloadCountSchema,
  // The downloads of each version over the same days.
  weeklyVersionDownloads: versionDownloadCountsSchema,
  // Every download of the days weeklyDownloads covers, those of CI included; null from a registry that does not send it.
  totalWeeklyDownloads: downloadCountSchema.nullable().default(null),
  // The same by version; null from a registry that does not send it.
  totalWeeklyVersionDownloads: versionDownloadCountsSchema.nullable().default(null),
  // One entry per UTC day of the last DOWNLOADS_HISTORY_DAYS days, the oldest first and the current day last.
  dailyDownloads: z.array(dailyDownloadsSchema),
});

export type PackageDownloads = z.infer<typeof packageDownloadsSchema>;

export const downloadsRoutes = {
  // docs/downloads.md says what a download is. Every count but the two totals is without the downloads of CI, as far as
  // the registry can tell them apart.
  getPackageDownloads: {
    kind: 'json',
    method: 'GET',
    path: '/packages/:name/downloads',
    accepts: [],
    request: z.object({ name: packageNameSchema }),
    response: packageDownloadsSchema,
  },
} satisfies RouteGroup;
