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

const packageDownloadsSchema = z.object({
  // The downloads of the current UTC day and the days before it, DOWNLOADS_WEEKLY_WINDOW_DAYS in all.
  weeklyDownloads: downloadCountSchema,
  // The downloads of each version over the same days; a version nobody downloaded in them is absent.
  weeklyVersionDownloads: z.record(versionSchema, downloadCountSchema),
  // One entry per UTC day of the last DOWNLOADS_HISTORY_DAYS days, the oldest first and the current day last.
  dailyDownloads: z.array(dailyDownloadsSchema),
});

export type PackageDownloads = z.infer<typeof packageDownloadsSchema>;

export const downloadsRoutes = {
  // docs/downloads.md says what a download is. Every count is without the downloads of CI, as far as the registry can
  // tell them apart.
  getPackageDownloads: {
    kind: 'json',
    method: 'GET',
    path: '/packages/:name/downloads',
    accepts: [],
    request: z.object({ name: packageNameSchema }),
    response: packageDownloadsSchema,
  },
} satisfies RouteGroup;
