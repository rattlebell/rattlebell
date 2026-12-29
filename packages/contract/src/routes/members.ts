import { z } from 'zod';

import { githubAccountSchema } from '../account.ts';
import { GITHUB_LOGIN_MAX_LENGTH, READ_TOKEN_MAX_LIFETIME_DAYS, READ_TOKEN_MIN_LIFETIME_DAYS } from '../limits.ts';
import { packageNameSchema, scopeSchema } from '../names.ts';
import { integritySchema, versionSchema } from '../versions.ts';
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

const memberReadTokenKinds: TokenKind[] = ['session', 'cli', 'read'];

type MemberRoute<TRequest extends z.ZodType, TResponse extends z.ZodType> =
  & Omit<JsonRouteEntry, 'request' | 'response'>
  & { request: TRequest; response: TResponse; };

// The route that answers a member what the public one answers everybody.
const buildMemberRoute = <TRequest extends z.ZodType, TResponse extends z.ZodType>(publicRoute: {
  method: 'GET';
  path: string;
  request: TRequest;
  response: TResponse;
}): MemberRoute<TRequest, TResponse> =>
{
  return {
    kind: 'json',
    method: publicRoute.method,
    path: `/members${publicRoute.path}`,
    accepts: memberReadTokenKinds,
    request: publicRoute.request,
    response: publicRoute.response,
  };
};

// A private package has no route of its downloads or its stars.
const memberPackageListingSchema = packageListingSchema.omit({ weeklyDownloads: true, starCount: true });

export type MemberPackageListing = z.infer<typeof memberPackageListingSchema>;

const scopeReaderSchema = githubAccountSchema.extend({ addedAt: z.iso.datetime() });

export type ScopeReader = z.infer<typeof scopeReaderSchema>;

const readTokenViewSchema = tokenViewSchema.omit({ kind: true }).extend({ label: z.string() });

export type ReadTokenView = z.infer<typeof readTokenViewSchema>;

// The login of a managed account of a company holds an underscore. The owner of a repository in trusted-publishing.ts
// holds none: a scope is derived from it, and an underscore could spell the scope of another account.
const githubLoginSchema = z.string().max(GITHUB_LOGIN_MAX_LENGTH).regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/u);

// What the members of a scope call for its private packages: its owners, the accounts with a reader role, and its read
// tokens. A route that takes session alone is for the owners.
//
// not-found stands for a scope, a package, or a version the caller has no right to as well as for one that does not
// exist, so no answer tells the two apart. Only what depends on the caller alone is refused before: the kind of its token,
// and with organization-check-due an add of a reader, a new read token, or a package to make public while its check is
// older than ORGANIZATION_CHECK_LIFETIME_HOURS. Taking a right back waits for no check.
export const membersRoutes = {
  // The scopes the caller reads private packages of; empty when there is none. So not-found says here that the registry
  // has no member routes.
  listMemberScopes: {
    kind: 'json',
    method: 'GET',
    path: '/members/scopes',
    accepts: memberReadTokenKinds,
    request: z.object({}),
    response: z.object({ scopes: z.array(z.object({ scope: scopeSchema })) }),
  },
  // The private packages of those scopes, by name.
  listMemberPackages: {
    kind: 'json',
    method: 'GET',
    path: '/members/packages',
    accepts: memberReadTokenKinds,
    request: z.object({ cursor: packageListingCursorSchema }),
    response: packageListingPageSchema.extend({ packages: z.array(memberPackageListingSchema) }),
  },
  // A client reads the path and the licensesPath of a served program without a token, so here each carries a signature in
  // its query, which ends soon: whoever holds the path can read the file until then.
  getPackageDocument: buildMemberRoute(packagesRoutes.getPackageDocument),
  getPackageScore: buildMemberRoute(packagesRoutes.getPackageScore),
  listVersionFiles: buildMemberRoute(packagesRoutes.listVersionFiles),
  getVersionFile: buildMemberRoute(packagesRoutes.getVersionFile),
  getCheckRun: buildMemberRoute(packagesRoutes.getCheckRun),
  // Where to download the tarball without a token until expiresAt.
  getVersionTarball: {
    kind: 'json',
    method: 'GET',
    path: '/members/packages/:name/versions/:version/tarball',
    accepts: memberReadTokenKinds,
    request: z.object({ name: packageNameSchema, version: versionSchema }),
    response: z.object({ url: z.url(), expiresAt: z.iso.datetime(), integrity: integritySchema }),
  },
  // Makes every version of the package public, once and for good: no route makes a public package private. A second call
  // changes nothing and answers the same.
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
  // Adding a reader again changes nothing and answers the same. invalid-request says that GitHub knows no account of the
  // login, github-unreachable that it did not answer.
  addScopeReader: {
    kind: 'json',
    method: 'POST',
    path: '/members/scopes/:scope/readers',
    accepts: ['session'],
    request: z.object({ scope: scopeSchema, githubLogin: githubLoginSchema }),
    response: z.object({ reader: scopeReaderSchema }),
  },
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
