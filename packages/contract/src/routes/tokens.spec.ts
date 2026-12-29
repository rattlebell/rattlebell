import { describe, expect, it } from 'vitest';

import { tokenKinds } from './entry.ts';
import { tokensRoutes } from './tokens.ts';

describe('listTokens', () =>
{
  // A released reader refuses the whole list for a kind it does not know.
  it('lists the kinds of token a released reader knows, and no other', () =>
  {
    const listedKinds = tokenKinds.filter((kind) =>
    {
      const token = {
        id: 'token-1',
        kind: kind,
        label: null,
        createdAt: '2026-01-01T00:00:00.000Z',
        expiresAt: '2026-02-01T00:00:00.000Z',
      };

      return tokensRoutes.listTokens.response.safeParse({ tokens: [token] }).success;
    });

    expect(listedKinds).toEqual(['session', 'cli', 'ci']);
  });
});
