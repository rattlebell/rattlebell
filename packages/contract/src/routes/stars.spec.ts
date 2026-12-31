import { describe, expect, it } from 'vitest';

import { starsRoutes } from './stars.ts';

const ownPackageStar = { isStarred: true, starCount: 3 };

describe('the answers about the stars of a package', () =>
{
  it.each([
    { route: 'getPackageStars', response: starsRoutes.getPackageStars.response, answer: { starCount: 3 } },
    { route: 'getOwnPackageStar', response: starsRoutes.getOwnPackageStar.response, answer: ownPackageStar },
    { route: 'starPackage', response: starsRoutes.starPackage.response, answer: ownPackageStar },
    { route: 'unstarPackage', response: starsRoutes.unstarPackage.response, answer: ownPackageStar },
  ])('name no account that gave one in $route', (example) =>
  {
    const namingAnswer = { ...example.answer, starredBy: ['octo-cat'], starredAt: '2026-01-01T00:00:00.000Z' };

    expect(example.response.parse(namingAnswer)).toEqual(example.answer);
  });
});

describe('listStarredPackages', () =>
{
  it('starts at the first page without a cursor, and refuses an empty one', () =>
  {
    const requestSchema = starsRoutes.listStarredPackages.request;

    expect(requestSchema.parse({})).toEqual({ cursor: null });
    expect(requestSchema.safeParse({ cursor: '' }).success).toBe(false);
  });

  it('answers a page of listings without the time a star was given', () =>
  {
    const listing = {
      name: 'acme__file_path',
      owner: 'acme',
      description: 'Paths of files.',
      latestVersion: '1.2.3',
      latestVersionCheckState: 'accepted',
      score: 87,
      scoreTenths: 874,
      keywords: [],
      starCount: 3,
      updatedAt: '2026-01-01T00:00:00.000Z',
      weeklyDownloads: 42,
      totalWeeklyDownloads: 512,
    };
    const listingWithStarTime = { ...listing, starredAt: '2026-01-02T00:00:00.000Z' };
    const page = { packages: [listingWithStarTime], nextCursor: 'page-2' };

    expect(starsRoutes.listStarredPackages.response.parse(page)).toEqual({
      packages: [listing],
      nextCursor: 'page-2',
    });
  });
});
