import type { AccountView } from '@rattlebell/contract/account';

import type { Command } from '../command.ts';

import { buildAside, buildStatus } from '../output/blocks.ts';

export type WhoamiResult = {
  registryUrl: string;
  account: AccountView;
};

export const whoamiCommand: Command<'whoami', WhoamiResult> = {
  run: async (input, context) =>
  {
    void input;

    if (context.token === null)
    {
      return {
        success: false,
        error: {
          code: 'not-logged-in',
          message: `No token is stored for ${context.registryUrl}, and RATTLEBELL_TOKEN is not set.`,
          fix:
            `Run \`bell login\` (with \`--registry ${context.registryUrl}\` when that is not the default registry), or set RATTLEBELL_TOKEN to a token of ${context.registryUrl}, then run the command again.`,
        },
      };
    }

    const account = await context.registry.auth.getAccount({});

    if (!account.success)
    {
      return account;
    }

    return { success: true, value: { registryUrl: context.registryUrl, account: account.value } };
  },
  blocks: (result) =>
  {
    const scopes = result.account.scopes.map((scope) =>
    {
      return `${scope.scope} (${scope.kind})`;
    }).join(', ');

    return [
      buildStatus({
        state: 'done',
        title: result.account.githubLogin,
        lines: [buildAside(result.registryUrl), buildAside(`Scopes: ${scopes}`)],
      }),
    ];
  },
};
