import { describe, expect, it } from 'vitest';

import { organizationsRoutes } from './organizations.ts';

describe('listOrganizations', () =>
{
  const { response } = organizationsRoutes.listOrganizations;
  const organization = { id: 42, login: 'Acme' };
  const owner = { githubId: 7, githubLogin: 'octocat', isCaller: true };

  it('reads an account before its first check', () =>
  {
    const answer = { checkedAt: null, isCheckDue: true, organizations: [] };

    expect(response.parse(answer)).toEqual(answer);
  });

  it('reads an organization of every standing', () =>
  {
    const answer = {
      checkedAt: '2026-01-01T00:00:00.000Z',
      isCheckDue: false,
      organizations: [
        { standing: 'managed', scope: 'acme', organization: organization, owners: [owner] },
        { standing: 'managed', scope: 'unbound', organization: null, owners: [owner] },
        { standing: 'lost', scope: 'former' },
        { standing: 'available', scope: 'acme', organization: organization },
        { standing: 'taken', scope: 'acme', organization: organization },
        { standing: 'unconfirmed', scope: 'acme', organization: organization },
        { standing: 'unnameable', organization: { id: 43, login: '42-labs' } },
      ],
    };

    expect(response.parse(answer)).toEqual(answer);
  });

  it('refuses a managed scope without an owner', () =>
  {
    const scope = { standing: 'managed', scope: 'acme', organization: organization, owners: [] };

    expect(response.safeParse({ checkedAt: null, isCheckDue: true, organizations: [scope] }).success).toBe(false);
  });
});

describe('removeScopeOwner', () =>
{
  const { request } = organizationsRoutes.removeScopeOwner;

  it('reads the id of the owner from its path parameter', () =>
  {
    expect(request.parse({ scope: 'acme', githubId: '583231' })).toEqual({ scope: 'acme', githubId: 583231 });
  });

  it.each(['0', 'octocat', String(Number.MAX_SAFE_INTEGER + 1)])('refuses the id %j', (text) =>
  {
    expect(request.safeParse({ scope: 'acme', githubId: text }).success).toBe(false);
  });
});
