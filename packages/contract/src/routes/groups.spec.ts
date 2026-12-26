import { describe, expect, it } from 'vitest';

import type { RouteGroup } from './entry.ts';

import { routeGroups } from './groups.ts';

describe('routeGroups', () =>
{
  // The edge would show the answer of one account to another.
  it('names maxAgeSeconds on a public GET alone', () =>
  {
    const groups: RouteGroup[] = Object.values(routeGroups);
    const cachedRoutes = groups
      .flatMap((group) => Object.values(group))
      .filter((route) => route.kind === 'json' && route.maxAgeSeconds !== undefined);

    expect(cachedRoutes).toContain(routeGroups.search.findPackages);
    expect(cachedRoutes.filter((route) => route.method !== 'GET' || route.accepts.length > 0)).toEqual([]);
  });
});
