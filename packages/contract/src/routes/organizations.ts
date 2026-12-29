import { z } from 'zod';

import { githubAccountSchema } from '../account.ts';
import { buildPositiveIntegerTextSchema } from '../integer-text.ts';
import { scopeSchema } from '../names.ts';
import { buildAccountBatchResultsSchema, buildAccountBatchSchema } from './account-batch.ts';

import type { RouteGroup } from './entry.ts';

const organizationSchema = z.object({
  // The numeric id of the organization at GitHub, which stands through a rename.
  id: z.number().int().positive(),
  // As GitHub spelled it at the last check of the account.
  login: z.string(),
});

const scopeOwnerSchema = githubAccountSchema.extend({
  // true for the account that asks, which removes every other owner but never itself.
  isCaller: z.boolean(),
});

export type ScopeOwner = z.infer<typeof scopeOwnerSchema>;

// One organization of the account, by where its scope stands.
const accountOrganizationSchema = z.discriminatedUnion('standing', [
  // The account manages the scope together with the other owners. The organization is null while the scope is bound to
  // none, or before the first check of the account.
  z.object({
    standing: z.literal('managed'),
    scope: scopeSchema,
    organization: organizationSchema.nullable(),
    // Every account that holds the scope, one whose own standing is lost too: only removeScopeOwner ends its right to
    // publish.
    owners: z.array(scopeOwnerSchema).min(1),
  }),
  // The account holds the scope and still publishes under it, but its last check does not name it an owner of the
  // organization, so it manages the scope no more.
  z.object({ standing: z.literal('lost'), scope: scopeSchema }),
  // The account owns the organization and can add its scope.
  z.object({ standing: z.literal('available'), scope: scopeSchema, organization: organizationSchema }),
  // The scope belongs to a person or to another organization.
  z.object({ standing: z.literal('taken'), scope: scopeSchema, organization: organizationSchema }),
  // Another account holds the scope, and nothing confirms yet that it stands for this organization. A check of that
  // account settles it.
  z.object({ standing: z.literal('unconfirmed'), scope: scopeSchema, organization: organizationSchema }),
  // The login of the organization spells no scope.
  z.object({ standing: z.literal('unnameable'), organization: organizationSchema }),
]);

export type AccountOrganization = z.infer<typeof accountOrganizationSchema>;

export const organizationsRoutes = {
  // The organization scopes the account holds, and the organizations its last check names an owner of.
  listOrganizations: {
    kind: 'json',
    method: 'GET',
    path: '/account/organizations',
    accepts: ['session'],
    request: z.object({}),
    response: z.object({
      // The end of the last check that GitHub answered; null before the first, and again once another owner removed the
      // account from a scope.
      checkedAt: z.iso.datetime().nullable(),
      // true while there is no check and once the last one is older than ORGANIZATION_CHECK_LIFETIME_HOURS. The routes
      // that need a fresh check then refuse with organization-check-due.
      isCheckDue: z.boolean(),
      organizations: z.array(accountOrganizationSchema),
    }),
  },
  // Makes the account an owner of each scope whose organization its check names. Adding a scope it owns changes nothing.
  // organization-check-due stands for all of them and fails the whole request.
  addOrganizations: {
    kind: 'json',
    method: 'POST',
    path: '/account/organizations',
    accepts: ['session'],
    request: z.object({ scopes: buildAccountBatchSchema(scopeSchema) }),
    response: z.object({
      results: buildAccountBatchResultsSchema({ itemShape: { scope: scopeSchema }, addedShape: {} }),
    }),
  },
  // Ends the right of another owner to manage the scope and to publish under it, and removes the trusted publishers
  // they added to its packages, with those from before the registry recorded who added one. Their stored check goes
  // too, so GitHub has to confirm them anew before they add the organization again. It refuses with
  // organization-check-due while the check of the caller is due.
  removeScopeOwner: {
    kind: 'json',
    method: 'DELETE',
    path: '/account/organizations/:scope/owners/:githubId',
    accepts: ['session'],
    request: z.object({
      scope: scopeSchema,
      githubId: buildPositiveIntegerTextSchema(Number.MAX_SAFE_INTEGER),
    }),
    response: z.object({ removed: z.literal(true) }),
  },
} satisfies RouteGroup;
