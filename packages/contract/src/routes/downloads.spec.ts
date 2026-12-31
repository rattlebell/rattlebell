import { describe, expect, it } from 'vitest';

import { downloadsRoutes } from './downloads.ts';

const { response } = downloadsRoutes.getPackageDownloads;

const downloadsWithoutTotals = {
  weeklyDownloads: 3,
  weeklyVersionDownloads: { '1.2.3': 3 },
  dailyDownloads: [{ day: '2026-12-19', downloads: 3 }],
};

describe('getPackageDownloads', () =>
{
  it('answers the weekly downloads with those of CI beside the ones without', () =>
  {
    const downloads = {
      ...downloadsWithoutTotals,
      totalWeeklyDownloads: 40,
      totalWeeklyVersionDownloads: { '1.2.2': 30, '1.2.3': 10 },
    };

    expect(response.parse(downloads)).toEqual(downloads);
  });

  it('reads the answer of a registry that sends no totals as one without them', () =>
  {
    expect(response.parse(downloadsWithoutTotals)).toEqual({
      ...downloadsWithoutTotals,
      totalWeeklyDownloads: null,
      totalWeeklyVersionDownloads: null,
    });
  });

  it.each([
    { totalWeeklyDownloads: -1 },
    { totalWeeklyVersionDownloads: { '1.2.3': 1.5 } },
    { totalWeeklyVersionDownloads: { latest: 1 } },
  ])('refuses %j, which is no count of downloads', (totals) =>
  {
    expect(response.safeParse({ ...downloadsWithoutTotals, ...totals }).success).toBe(false);
  });
});
