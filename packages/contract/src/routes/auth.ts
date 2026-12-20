import { z } from 'zod';

import { accountViewSchema } from '../account.ts';
import { GITHUB_LOGIN_MAX_LENGTH } from '../limits.ts';

import type { RouteGroup } from './entry.ts';

// A path of the website to go back to after a flow; never another origin.
const returnPathSchema = z.string().regex(/^[/](?![/\\])/u).default('/');

export const authRoutes = {
  startGithubLogin: {
    kind: 'navigation',
    method: 'GET',
    path: '/auth/github/start',
    accepts: [],
    request: z.object({
      returnTo: returnPathSchema,
      // true shows the account picker of GitHub, so a browser signed in to one GitHub account can sign in with another.
      chooseAccount: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
    }),
  },
  // Sends a signed-in account through GitHub again, with the right to read organizations, to claim the scope of one.
  startOrganizationClaim: {
    kind: 'navigation',
    method: 'GET',
    path: '/auth/github/claim',
    accepts: ['session'],
    request: z.object({ organization: z.string().min(1).max(GITHUB_LOGIN_MAX_LENGTH) }),
  },
  // The one callback of the GitHub OAuth app. It reads from the cookie of the flow whether it ends a login or a claim.
  finishGithubFlow: {
    kind: 'navigation',
    method: 'GET',
    path: '/auth/github/callback',
    accepts: [],
    request: z.object({
      code: z.string().min(1).nullable().default(null),
      state: z.string().min(1).nullable().default(null),
      // GitHub names the reason here when the user refused.
      error: z.string().nullable().default(null),
    }),
  },
  logout: {
    kind: 'navigation',
    method: 'POST',
    path: '/auth/logout',
    accepts: ['session'],
    request: z.object({}),
  },
  getAccount: {
    kind: 'json',
    method: 'GET',
    path: '/account',
    accepts: ['session', 'cli'],
    request: z.object({}),
    response: accountViewSchema,
  },
} satisfies RouteGroup;
