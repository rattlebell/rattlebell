import { describe, expect, it } from 'vitest';

import { bellErrorSchema } from '../errors.ts';
import { closedRouteError, closedRoutePaths } from './closed-routes.ts';
import { packagesRoutes } from './packages.ts';
import { toolchainsRoutes } from './toolchains.ts';

describe('closedRoutePaths', () =>
{
  // Goes with the entries once they leave the route groups.
  it('names the path of every route a bell before version 0.9.0 reads and a newer one does not', () =>
  {
    const replacedRoutes = [
      packagesRoutes.getIndexDocument,
      packagesRoutes.listPackages,
      packagesRoutes.getTrendingPackages,
      packagesRoutes.getPlatformCheck,
      packagesRoutes.getLatestPlatformChecks,
      toolchainsRoutes.listToolchains,
    ];

    expect(closedRoutePaths).toEqual(replacedRoutes.map((route) => route.path));
    expect(new Set(replacedRoutes.map((route) => route.method))).toEqual(new Set(['GET']));
  });

  it('names no path of a route that replaces one', () =>
  {
    const closedPaths = new Set<string>(closedRoutePaths);
    const replacingPaths = [
      packagesRoutes.getPackageDocument.path,
      packagesRoutes.searchPackages.path,
      packagesRoutes.getTrendingPackageList.path,
      packagesRoutes.getCheckRun.path,
      packagesRoutes.getLatestChecks.path,
      toolchainsRoutes.getToolchainList.path,
    ];

    expect(replacingPaths.filter((path) => closedPaths.has(path))).toEqual([]);
  });
});

describe('closedRouteError', () =>
{
  // Every bell from 0.1.0 to 0.8.0 reads invalid-request, and none reads a code that joined later.
  it('carries a code every released bell reads, and names the update in the message a frozen install prints', () =>
  {
    expect(bellErrorSchema.parse(closedRouteError)).toEqual(closedRouteError);
    expect(closedRouteError.code).toBe('invalid-request');
    expect(closedRouteError.message).toContain('https://rattlebell.com/docs/install-the-cli#update');
  });
});
