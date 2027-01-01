import type { Command } from '../command.ts';

import { buildAside, buildStatus } from '../output/blocks.ts';
import { openTokenClient } from '../private-packages/token-client.ts';

export type LogoutResult = {
  registryUrl: string;
  hadToken: boolean;
};

export const logoutCommand: Command<'logout', LogoutResult> = {
  run: async (input, context) =>
  {
    void input;

    const stored = await context.credentials.loadToken(context.registryUrl);

    if (!stored.success)
    {
      return stored;
    }

    if (stored.value === null)
    {
      return { success: true, value: { registryUrl: context.registryUrl, hadToken: false } };
    }

    // The stored token, never context.token, which is the token of RATTLEBELL_TOKEN while that is set.
    const client = openTokenClient({ registryUrl: context.registryUrl, fetch: context.fetch, token: stored.value });
    const revoked = await client.tokens.revokeCurrentToken({});

    if (!revoked.success && revoked.error.code !== 'unauthenticated')
    {
      context.report({
        kind: 'notice',
        text:
          `${context.registryUrl} did not revoke the stored token (${revoked.error.code}), so it may stay valid there until it expires.`,
      });
    }

    const deleted = await context.credentials.deleteToken(context.registryUrl);

    if (!deleted.success)
    {
      return deleted;
    }

    return { success: true, value: { registryUrl: context.registryUrl, hadToken: true } };
  },
  blocks: (result) =>
  {
    return [
      buildStatus({
        state: 'done',
        title: result.hadToken ? 'Logged out' : 'No token was stored',
        lines: [buildAside(result.registryUrl)],
      }),
    ];
  },
};
