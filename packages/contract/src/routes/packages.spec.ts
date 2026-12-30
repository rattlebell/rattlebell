import { describe, expect, it } from 'vitest';

import { packageListingSchema, packagesRoutes } from './packages.ts';

const uncheckedFields = {
  name: 'acme__file_path',
  owner: 'acme',
  description: 'Paths of files.',
  latestVersion: '1.2.3',
  updatedAt: '2026-01-01T00:00:00.000Z',
  weeklyDownloads: 42,
};

const firstPublishedAt = '2025-12-01T00:00:00.000Z';

// What the lists of the current generation alone hold beside the state.
const currentFigures = { score: 87, scoreTenths: 874, keywords: ['path'], starCount: 12, totalWeeklyDownloads: 512 };

// The same from a registry that sends none of them.
const absentFigures = { score: null, scoreTenths: null, keywords: [], starCount: null, totalWeeklyDownloads: null };

describe.each([
  {
    generation: 'new',
    page: packagesRoutes.searchPackages.response,
    trending: packagesRoutes.getTrendingPackageList.response,
    state: { latestVersionCheckState: 'not-checked', ...currentFigures },
    nullState: { latestVersionCheckState: null, ...absentFigures },
    otherState: { latestVersionPlatformCheckState: 'accepted' },
  },
  {
    generation: 'deprecated',
    page: packagesRoutes.listPackages.response,
    trending: packagesRoutes.getTrendingPackages.response,
    state: { latestVersionPlatformCheckState: 'accepted' },
    nullState: { latestVersionPlatformCheckState: null },
    otherState: { latestVersionCheckState: 'not-checked', ...currentFigures },
  },
])('the $generation package lists', (lists) =>
{
  const entry = { ...uncheckedFields, ...lists.state };
  const entryOfBoth = { ...entry, ...lists.otherState };
  const versionlessEntry = { ...uncheckedFields, latestVersion: null, ...lists.nullState };

  it('answer the fields of their generation alone', () =>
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

describe('packageListingSchema', () =>
{
  const olderListing = { ...uncheckedFields, latestVersionCheckState: 'accepted' };

  it('reads the listing of a registry that sends none of the newer fields as one without them', () =>
  {
    expect(packageListingSchema.parse(olderListing)).toEqual({ ...olderListing, ...absentFigures });
  });

  it.each([
    { score: 101 },
    { starCount: -1 },
    { starCount: 1.5 },
    { totalWeeklyDownloads: -1 },
  ])('refuses %j, which is out of range', (figure) =>
  {
    expect(packageListingSchema.safeParse({ ...olderListing, ...figure }).success).toBe(false);
  });

  it('refuses a keyword outside its normal form', () =>
  {
    expect(packageListingSchema.safeParse({ ...olderListing, keywords: ['File Path'] }).success).toBe(false);
  });
});
