import { describe, expect, it } from 'vitest';

import type { JsonRouteEntry } from './entry.ts';

import { GITHUB_LOGIN_MAX_LENGTH, READ_TOKEN_MAX_LIFETIME_DAYS, READ_TOKEN_MIN_LIFETIME_DAYS } from '../limits.ts';
import { closedRoutePaths } from './closed-routes.ts';
import { membersRoutes } from './members.ts';
import { packagesRoutes } from './packages.ts';

describe('membersRoutes', () =>
{
  const routes: [string, JsonRouteEntry][] = Object.entries(membersRoutes);

  it.each(routes)(
    'takes on %s the tokens of a reader for a GET of a package, and else a session alone',
    (_name, route) =>
    {
      const isOwnersRoute = route.method !== 'GET' || route.path.startsWith('/members/scopes/');

      expect(route.path).toMatch(/^\/members\//u);
      expect(route.accepts).toEqual(isOwnersRoute ? ['session'] : ['session', 'cli', 'read']);
    },
  );

  const closedPaths = new Set<string>(closedRoutePaths);
  const publicPackageRoutes: [string, JsonRouteEntry][] = Object.entries(packagesRoutes).filter(
    ([, route]) => route.path.startsWith('/packages/:name/') && !closedPaths.has(route.path),
  );

  it.each(publicPackageRoutes)(
    'reads and answers on %s what the public route of the name does',
    (name, publicRoute) =>
    {
      const memberRoute = routes.find(([memberName]) => memberName === name)?.[1];

      expect(memberRoute?.path).toBe(`/members${publicRoute.path}`);
      expect(memberRoute?.request).toBe(publicRoute.request);
      expect(memberRoute?.response).toBe(publicRoute.response);
    },
  );
});

describe('listMemberPackages', () =>
{
  it('answers a page of listings without the figures of a public package', () =>
  {
    const listing = {
      name: 'acme__billing',
      owner: 'acme',
      description: 'Invoices.',
      latestVersion: '1.2.3',
      latestVersionCheckState: 'accepted',
      score: 87,
      scoreTenths: 874,
      keywords: ['invoice'],
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const publicFigures = { weeklyDownloads: 3, totalWeeklyDownloads: 40, starCount: 1 };
    const page = { packages: [{ ...listing, ...publicFigures }], nextCursor: 'next' };

    expect(membersRoutes.listMemberPackages.response.parse(page)).toEqual({ packages: [listing], nextCursor: 'next' });
  });
});

describe('makePackagePublic', () =>
{
  it('answers no other visibility than public', () =>
  {
    const { response } = membersRoutes.makePackagePublic;

    expect(response.safeParse({ name: 'acme__billing', visibility: 'public' }).success).toBe(true);
    expect(response.safeParse({ name: 'acme__billing', visibility: 'private' }).success).toBe(false);
  });
});

describe('addScopeReader', () =>
{
  const { request } = membersRoutes.addScopeReader;

  it.each(['octocat', 'Octo-Cat', '42-labs', 'octocat_acme', 'x'.repeat(GITHUB_LOGIN_MAX_LENGTH)])(
    'takes the login %j',
    (githubLogin) =>
    {
      expect(request.parse({ scope: 'acme', githubLogin: githubLogin }).githubLogin).toBe(githubLogin);
    },
  );

  it.each(['', '-octocat', '@octocat', 'octo cat', '../octocat', 'x'.repeat(GITHUB_LOGIN_MAX_LENGTH + 1)])(
    'refuses %j, which is no login',
    (githubLogin) =>
    {
      expect(request.safeParse({ scope: 'acme', githubLogin: githubLogin }).success).toBe(false);
    },
  );
});

describe('the read tokens of a scope', () =>
{
  const token = {
    id: 'token-1',
    label: 'CI of the shop',
    createdAt: '2026-01-01T00:00:00.000Z',
    expiresAt: '2026-04-01T00:00:00.000Z',
  };
  const { createReadToken, listReadTokens } = membersRoutes;

  it.each([READ_TOKEN_MIN_LIFETIME_DAYS, READ_TOKEN_MAX_LIFETIME_DAYS])('are created for %i days', (lifetimeDays) =>
  {
    const request = { scope: 'acme', label: token.label, lifetimeDays: lifetimeDays };

    expect(createReadToken.request.parse(request)).toEqual(request);
  });

  it.each([READ_TOKEN_MIN_LIFETIME_DAYS - 1, READ_TOKEN_MAX_LIFETIME_DAYS + 1, 1.5])(
    'are not created for %d days',
    (lifetimeDays) =>
    {
      const request = { scope: 'acme', label: token.label, lifetimeDays: lifetimeDays };

      expect(createReadToken.request.safeParse(request).success).toBe(false);
    },
  );

  it('show their secret in the answer of their creation alone', () =>
  {
    const created = { token: token, secret: 'secret-of-the-spec' };

    expect(createReadToken.response.parse(created)).toEqual(created);
    expect(listReadTokens.response.parse({ tokens: [{ ...token, secret: created.secret }] })).toEqual({
      tokens: [token],
    });
  });
});
