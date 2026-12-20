import { z } from 'zod';

import { GITHUB_LOGIN_MAX_LENGTH, OIDC_TOKEN_MAX_LENGTH } from '../limits.ts';
import { packageNameSchema } from '../names.ts';

import type { RouteGroup } from './entry.ts';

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

export const trustedPublishingRoutes = {
  // The trusted publishers of the package that act for a scope of the session's account.
  listTrustedPublishers: {
    kind: 'json',
    method: 'GET',
    path: '/packages/:name/trusted-publishers',
    accepts: ['session'],
    request: z.object({ name: packageNameSchema }),
    response: z.object({ trustedPublishers: z.array(trustedPublisherViewSchema) }),
  },
  // Adding an equal publisher again, of the same repository id, workflow, and environment, refreshes its names.
  addTrustedPublisher: {
    kind: 'json',
    method: 'POST',
    path: '/packages/:name/trusted-publishers',
    accepts: ['session'],
    request: z.object({
      name: packageNameSchema,
      repository: z.string().regex(repositoryExpression),
      workflow: workflowFileSchema,
      environment: z.string().trim().min(1).max(ENVIRONMENT_MAX_LENGTH).nullable().default(null),
    }),
    response: z.object({ trustedPublisher: trustedPublisherViewSchema }),
  },
  removeTrustedPublisher: {
    kind: 'json',
    method: 'DELETE',
    path: '/packages/:name/trusted-publishers/:id',
    accepts: ['session'],
    request: z.object({ name: packageNameSchema, id: z.string().min(1) }),
    response: z.object({ removed: z.literal(true) }),
  },
  // Exchanges the OIDC token GitHub Actions issued to a job for a short-lived token that publishes this package.
  exchangeOidcToken: {
    kind: 'json',
    method: 'POST',
    path: '/packages/:name/trusted-publishing/exchange',
    accepts: [],
    request: z.object({ name: packageNameSchema, oidcToken: z.string().min(1).max(OIDC_TOKEN_MAX_LENGTH) }),
    response: issuedTokenSchema,
  },
} satisfies RouteGroup;
