import { describe, expect, it } from 'vitest';

import { authRoutes } from './auth.ts';

describe.each([
  { route: 'startGithubLogin', request: authRoutes.startGithubLogin.request },
  { route: 'startOrganizationCheck', request: authRoutes.startOrganizationCheck.request },
])('the returnTo of $route', (flow) =>
{
  it.each(['/', '/account/trusted-publishers?name=acme__http'])('takes the path %j', (returnTo) =>
  {
    expect(flow.request.parse({ returnTo: returnTo }).returnTo).toBe(returnTo);
  });

  it.each([
    'https://example.com',
    '//example.com',
    '/\\example.com',
    '/\t/example.com',
    '/\n/example.com',
    '/\r/example.com',
  ])('refuses %j, which a browser reads as another origin', (returnTo) =>
  {
    expect(flow.request.safeParse({ returnTo: returnTo }).success).toBe(false);
  });
});
