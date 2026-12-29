import { z } from 'zod';

import { GITHUB_LOGIN_MAX_LENGTH, OIDC_TOKEN_MAX_LENGTH } from '../limits.ts';
import { packageNameSchema } from '../names.ts';

import type { RouteGroup } from './entry.ts';

import { buildAccountBatchResultsSchema, buildAccountBatchSchema } from './account-batch.ts';
import { issuedTokenSchema } from './tokens.ts';

const WORKFLOW_FILE_MAX_LENGTH = 255;
const ENVIRONMENT_MAX_LENGTH = 255;
const REPOSITORY_NAME_MAX_LENGTH = 100;

const repositoryOwnerPattern = `[A-Za-z0-9][A-Za-z0-9-]{0,${GITHUB_LOGIN_MAX_LENGTH - 1}}`;
// A repository name is never `.` or `..`.
const repositoryNamePattern = `(?!\\.\\.?$)[A-Za-z0-9._-]{1,${REPOSITORY_NAME_MAX_LENGTH}}`;
// A GitHub owner, a slash, and a repository name as GitHub spells them.
const repositoryExpression = new RegExp(`^${repositoryOwnerPattern}/${repositoryNamePattern}$`, 'u');

// The file name of a workflow below .github/workflows, without its folder. No @, which separates the ref in the
// workflow_ref claim of GitHub Actions.
const workflowFileSchema = z.string().max(WORKFLOW_FILE_MAX_LENGTH).regex(/^[^/@\p{Cc}]+\.ya?ml$/u);

export const trustedPublisherViewSchema = z.object({
  id: z.string(),
  // owner/name as GitHub spelled them when the publisher was added.
  repository: z.string(),
  repositoryId: z.number().int(),
  ownerId: z.number().int(),
  workflow: z.string(),
  // null for a publisher that accepts a job in any environment or in none.
  environment: z.string().nullable(),
  createdAt: z.iso.datetime(),
});

export type TrustedPublisherView = z.infer<typeof trustedPublisherViewSchema>;

const accountTrustedPublisherSchema = trustedPublisherViewSchema.extend({
  // A package nobody published yet can have trusted publishers too.
  packageName: packageNameSchema,
  // The last add of an equal publisher, which refreshed its names; createdAt while there was only one.
  refreshedAt: z.iso.datetime(),
});

export type AccountTrustedPublisher = z.infer<typeof accountTrustedPublisherSchema>;

// What an add trusts to publish, whatever the packages.
const trustedPublisherTrustSchema = z.object({
  repository: z.string().regex(repositoryExpression),
  workflow: workflowFileSchema,
  environment: z.string().trim().min(1).max(ENVIRONMENT_MAX_LENGTH).nullable().default(null),
});

export const trustedPublishingRoutes = {
  // Every trusted publisher that acts for a scope the account manages. isComplete is false while the registry still
  // prepares the list, which can then miss publishers.
  listAccountTrustedPublishers: {
    kind: 'json',
    method: 'GET',
    path: '/account/trusted-publishers',
    accepts: ['session'],
    request: z.object({}),
    response: z.object({
      isComplete: z.boolean(),
      trustedPublishers: z.array(accountTrustedPublisherSchema),
    }),
  },
  // Adds one trusted publisher to several packages, each as addTrustedPublisher adds it to one. A refusal that stands
  // for all of them, such as organization-check-due or a repository GitHub does not show, fails the whole request.
  addTrustedPublisherToPackages: {
    kind: 'json',
    method: 'POST',
    path: '/account/trusted-publishers',
    accepts: ['session'],
    request: trustedPublisherTrustSchema.extend({ names: buildAccountBatchSchema(packageNameSchema) }),
    response: z.object({
      results: buildAccountBatchResultsSchema({
        itemShape: { name: packageNameSchema },
        addedShape: { trustedPublisher: trustedPublisherViewSchema },
      }),
    }),
  },
  // The trusted publishers of the package that act for a scope of the session's account.
  listTrustedPublishers: {
    kind: 'json',
    method: 'GET',
    path: '/packages/:name/trusted-publishers',
    accepts: ['session'],
    request: z.object({ name: packageNameSchema }),
    response: z.object({ trustedPublishers: z.array(trustedPublisherViewSchema) }),
  },
  // Adding an equal publisher again, of the same repository id, workflow, and environment, refreshes its names. Every
  // add needs a check of the organizations within ORGANIZATION_CHECK_LIFETIME_HOURS, else organization-check-due.
  addTrustedPublisher: {
    kind: 'json',
    method: 'POST',
    path: '/packages/:name/trusted-publishers',
    accepts: ['session'],
    request: trustedPublisherTrustSchema.extend({ name: packageNameSchema }),
    response: z.object({ trustedPublisher: trustedPublisherViewSchema }),
  },
  // Needs a check of the organizations within ORGANIZATION_CHECK_LIFETIME_HOURS, as an add does, else
  // organization-check-due.
  removeTrustedPublisher: {
    kind: 'json',
    method: 'DELETE',
    path: '/packages/:name/trusted-publishers/:id',
    accepts: ['session'],
    request: z.object({ name: packageNameSchema, id: z.string().min(1) }),
    response: z.object({ removed: z.literal(true) }),
  },
  // Exchanges the OIDC token GitHub Actions issued to a job for a short-lived token that publishes this package. A
  // trusted publisher whose adding account no longer holds its scope matches no job.
  exchangeOidcToken: {
    kind: 'json',
    method: 'POST',
    path: '/packages/:name/trusted-publishing/exchange',
    accepts: [],
    request: z.object({ name: packageNameSchema, oidcToken: z.string().min(1).max(OIDC_TOKEN_MAX_LENGTH) }),
    response: issuedTokenSchema,
  },
} satisfies RouteGroup;
