import { z } from 'zod';

import { githubAccountSchema } from '../account.ts';
import { GITHUB_LOGIN_MAX_LENGTH, READ_TOKEN_MAX_LIFETIME_DAYS, READ_TOKEN_MIN_LIFETIME_DAYS } from '../limits.ts';
import { packageNameSchema, scopeSchema } from '../names.ts';
import { versionIdentitySchema } from '../version-identity.ts';
import { integritySchema } from '../versions.ts';
import { organizationsRoutes } from './organizations.ts';
import {
  packageListingCursorSchema,
  packageListingPageSchema,
  packageListingSchema,
  packagesRoutes,
} from './packages.ts';
import { packageVisibilitySchema } from './publish.ts';
import { tokensRoutes, tokenViewSchema } from './tokens.ts';

import type { JsonRouteEntry, RouteGroup, TokenKind } from './entry.ts';

const readingRouteTokenKinds: TokenKind[] = ['session', 'cli', 'read'];

// The route that answers a member what the public one answers everybody. The bound names maxAgeSeconds?: never, since
// a cache time of a public entry must never reach a private answer.
const buildMemberRoute = <TRoute extends JsonRouteEntry & { method: 'GET'; maxAgeSeconds?: never; }>(
  publicRoute: TRoute,
): Omit<TRoute, 'path' | 'accepts'> & Pick<JsonRouteEntry, 'path' | 'accepts'> =>
{
  return {
    ...publicRoute,
    path: `/members${publicRoute.path}`,
    accepts: readingRouteTokenKinds,
  };
};

const memberScopesSchema = z.object({ scopes: z.array(z.object({ scope: scopeSchema })) });

export type MemberScopes = z.infer<typeof memberScopesSchema>;

// A private package has no route of its downloads or its stars.
const memberPackageListingSchema = packageListingSchema.omit({
  weeklyDownloads: true,
  totalWeeklyDownloads: true,
  starCount: true,
});

export type MemberPackageListing = z.infer<typeof memberPackageListingSchema>;

const scopeReaderSchema = githubAccountSchema.extend({ addedAt: z.iso.datetime() });

export type ScopeReader = z.infer<typeof scopeReaderSchema>;

const readTokenViewSchema = tokenViewSchema.omit({ kind: true }).extend({ label: z.string() });

export type ReadTokenView = z.infer<typeof readTokenViewSchema>;

// The login of a managed account of a company holds an underscore. The owner of a repository in trusted-publishing.ts
// holds none: a scope is derived from it, and an underscore could spell the scope of another account.
const githubLoginSchema = z.string().max(GITHUB_LOGIN_MAX_LENGTH).regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/u);

// What the members of a scope call for its private packages: its owners, its readers, and its read tokens; a route
// that takes session alone is for the owners. not-found stands for a scope, a package, or a version the caller has no
// right to as well as for one that does not exist, so no answer tells the two apart.
export const membersRoutes = {
  // The scopes the caller reads private packages of; empty when there is none. So not-found says here that the registry
  // does not serve this group yet, and holds no private package. Once it serves the group, it serves every route of it.
  listMemberScopes: {
    kind: 'json',
    method: 'GET',
    path: '/members/scopes',
    accepts: readingRouteTokenKinds,
    request: z.object({}),
    response: memberScopesSchema,
  },
  // The private packages of those scopes, by name.
  listMemberPackages: {
    kind: 'json',
    method: 'GET',
    path: '/members/packages',
    accepts: readingRouteTokenKinds,
    request: z.object({ cursor: packageListingCursorSchema }),
    response: packageListingPageSchema.extend({ packages: z.array(memberPackageListingSchema) }),
  },
  // A client reads the path and the licensesPath of a served program without a token, so here each carries a signature in
  // its query, which ends soon: whoever holds the path can read the file until then.
  getPackageDocument: buildMemberRoute(packagesRoutes.getPackageDocument),
  getPackageScore: buildMemberRoute(packagesRoutes.getPackageScore),
  listVersionFiles: buildMemberRoute(packagesRoutes.listVersionFiles),
  getVersionFile: buildMemberRoute(packagesRoutes.getVersionFile),
  getContractsDocument: buildMemberRoute(packagesRoutes.getContractsDocument),
  getVersionCapabilities: buildMemberRoute(packagesRoutes.getVersionCapabilities),
  getCheckRun: buildMemberRoute(packagesRoutes.getCheckRun),
  // Where to download the tarball without a token until expiresAt.
  getVersionTarball: {
    kind: 'json',
    method: 'GET',
    path: '/members/packages/:name/versions/:version/tarball',
    accepts: readingRouteTokenKinds,
    request: versionIdentitySchema,
    response: z.object({ url: z.url(), expiresAt: z.iso.datetime(), integrity: integritySchema }),
  },
  // Makes every version of the package public, once and for good: no route makes a public package private.
  // A second call changes nothing and answers the same. While the check of the caller is due it refuses with
  // organization-check-due, before it weighs the right to the package.
  makePackagePublic: {
    kind: 'json',
    method: 'POST',
    path: '/members/packages/:name/make-public',
    accepts: ['session'],
    request: z.object({ name: packageNameSchema }),
    response: z.object({ name: packageNameSchema, visibility: packageVisibilitySchema.extract(['public']) }),
  },
  listScopeReaders: {
    kind: 'json',
    method: 'GET',
    path: '/members/scopes/:scope/readers',
    accepts: ['session'],
    request: z.object({ scope: scopeSchema }),
    response: z.object({ readers: z.array(scopeReaderSchema) }),
  },
  // Adding a reader again changes nothing and answers the same. organization-check-due comes before the right to
  // the scope is weighed; invalid-request says that GitHub knows no account of the login, github-unreachable that it
  // did not answer.
  addScopeReader: {
    kind: 'json',
    method: 'POST',
    path: '/members/scopes/:scope/readers',
    accepts: ['session'],
    request: z.object({ scope: scopeSchema, githubLogin: githubLoginSchema }),
    response: z.object({ reader: scopeReaderSchema }),
  },
  // Taking a right back waits for no check of the organizations, here and at revokeReadToken.
  removeScopeReader: {
    kind: 'json',
    method: 'DELETE',
    path: '/members/scopes/:scope/readers/:githubId',
    accepts: ['session'],
    request: organizationsRoutes.removeScopeOwner.request,
    response: organizationsRoutes.removeScopeOwner.response,
  },
  listReadTokens: {
    kind: 'json',
    method: 'GET',
    path: '/members/scopes/:scope/read-tokens',
    accepts: ['session'],
    request: z.object({ scope: scopeSchema }),
    response: z.object({ tokens: z.array(readTokenViewSchema) }),
  },
  // The secret stands in this answer alone. While the check of the caller is due it refuses with
  // organization-check-due, before it weighs the right to the scope.
  createReadToken: {
    kind: 'json',
    method: 'POST',
    path: '/members/scopes/:scope/read-tokens',
    accepts: ['session'],
    request: tokensRoutes.createCiToken.request.extend({
      scope: scopeSchema,
      lifetimeDays: z.number().int().min(READ_TOKEN_MIN_LIFETIME_DAYS).max(READ_TOKEN_MAX_LIFETIME_DAYS),
    }),
    response: tokensRoutes.createCiToken.response.extend({ token: readTokenViewSchema }),
  },
  revokeReadToken: {
    kind: 'json',
    method: 'DELETE',
    path: '/members/scopes/:scope/read-tokens/:id',
    accepts: ['session'],
    request: tokensRoutes.revokeToken.request.extend({ scope: scopeSchema }),
    response: tokensRoutes.revokeToken.response,
  },
} satisfies RouteGroup;
