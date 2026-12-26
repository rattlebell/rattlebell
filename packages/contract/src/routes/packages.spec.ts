import { describe, expect, it } from 'vitest';

import { packagesRoutes } from './packages.ts';

const uncheckedFields = {
  name: 'acme__file_path',
  owner: 'acme',
  description: 'Paths of files.',
  latestVersion: '1.2.3',
  updatedAt: '2026-01-01T00:00:00.000Z',
  weeklyDownloads: 42,
};

const firstPublishedAt = '2025-12-01T00:00:00.000Z';

describe.each([
  {
    generation: 'new',
    page: packagesRoutes.searchPackages.response,
    trending: packagesRoutes.getTrendingPackageList.response,
    state: { latestVersionCheckState: 'not-checked' },
    nullState: { latestVersionCheckState: null },
    otherState: { latestVersionPlatformCheckState: 'accepted' },
  },
  {
    generation: 'deprecated',
    page: packagesRoutes.listPackages.response,
    trending: packagesRoutes.getTrendingPackages.response,
    state: { latestVersionPlatformCheckState: 'accepted' },
    nullState: { latestVersionPlatformCheckState: null },
    otherState: { latestVersionCheckState: 'not-checked' },
  },
])('the $generation package lists', (lists) =>
{
  const entry = { ...uncheckedFields, ...lists.state };
  const entryOfBoth = { ...entry, ...lists.otherState };
  const versionlessEntry = { ...uncheckedFields, latestVersion: null, ...lists.nullState };

  it('answer the check state under the name of their generation alone', () =>
  {
    expect(lists.page.parse({ packages: [entryOfBoth], nextCursor: null })).toEqual({
      packages: [entry],
      nextCursor: null,
    });
    expect(lists.trending.parse({
      mostDownloaded: [entryOfBoth],
      newest: [{ ...entryOfBoth, firstPublishedAt: firstPublishedAt }],
    })).toEqual({
      mostDownloaded: [entry],
      newest: [{ ...entry, firstPublishedAt: firstPublishedAt }],
    });
  });

  it('take a null state everywhere but in mostDownloaded', () =>
  {
    const newest = [{ ...versionlessEntry, firstPublishedAt: firstPublishedAt }];
    const mostDownloaded = [{ ...entry, ...lists.nullState }];

    expect(lists.page.safeParse({ packages: [versionlessEntry], nextCursor: null }).success).toBe(true);
    expect(lists.trending.safeParse({ mostDownloaded: [], newest: newest }).success).toBe(true);
    expect(lists.trending.safeParse({ mostDownloaded: mostDownloaded, newest: [] }).success).toBe(false);
  });
});
