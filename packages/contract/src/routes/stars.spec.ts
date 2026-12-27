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
