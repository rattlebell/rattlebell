import { describe, expect, it } from 'vitest';

import type { RouteGroup } from './entry.ts';

import { routeGroups } from './groups.ts';

describe('routeGroups', () =>
{
  const groups: RouteGroup[] = Object.values(routeGroups);
  const routes = groups.flatMap((group) => Object.values(group));

  // The edge would show the answer of one account to another.
  it('names maxAgeSeconds on a public GET alone', () =>
  {
    const cachedRoutes = routes.filter((route) => route.kind === 'json' && route.maxAgeSeconds !== undefined);

    expect(cachedRoutes).toContain(routeGroups.search.findPackages);
    expect(cachedRoutes.filter((route) => route.method !== 'GET' || route.accepts.length > 0)).toEqual([]);
  });

  it('takes a read token on the routes of members alone', () =>
  {
    const readTokenGroups = groups.filter((group) =>
    {
      return Object.values(group).some((route) => route.accepts.includes('read'));
    });

    expect(readTokenGroups).toEqual([routeGroups.members]);
  });

  it('holds one route per method and path', () =>
  {
    const addresses = routes.map((route) => `${route.method} ${route.path}`);

    expect(addresses.filter((address, index) => addresses.indexOf(address) !== index)).toEqual([]);
  });
});
