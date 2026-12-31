import type { BellError, BellResult } from '@rattlebell/contract/errors';

import type { Command, CommandContext } from '../command.ts';
import type { RegistryTokenName } from '../private-packages/reading-token.ts';

import { buildAside, buildStatus } from '../output/blocks.ts';
import { findEnvironmentToken, registryTokenNames } from '../private-packages/reading-token.ts';
import { openTokenClient } from '../private-packages/token-client.ts';

export type LoginResult = {
  registryUrl: string;
  githubLogin: string;
};

// What a variable that is set hides of the login.
const environmentTokenNotices: Record<RegistryTokenName, string> = {
  RATTLEBELL_TOKEN:
    'RATTLEBELL_TOKEN is set, so bell uses it before the token this login stores for as long as it stays set.',
  RATTLEBELL_READ_TOKEN:
    'RATTLEBELL_READ_TOKEN is set, so bell reads private packages with it and not with the token this login stores for as long as it stays set.',
};

// The global setTimeout, so that fake timers of a spec drive the wait.
const waitForSeconds = (seconds: number): Promise<void> =>
{
  return new Promise((resolve) =>
  {
    setTimeout(resolve, seconds * 1000);
  });
};

const buildDeviceCodeExpiredError = (params: {
  userCode: string;
  verificationUrl: string;
  expiresInSeconds: number;
}): BellError =>
{
  return {
    code: 'device-code-expired',
    message:
      `The user code ${params.userCode} was not approved within its lifetime of ${params.expiresInSeconds} seconds.`,
    fix:
      `Run \`bell login\` again and approve the new user code at ${params.verificationUrl} within ${params.expiresInSeconds} seconds.`,
  };
};

// Polls until the account approved the user code; a rate-limited answer stretches the interval, as RFC 8628 asks.
const pollDeviceLoginSecret = async (params: {
  context: CommandContext;
  deviceCode: string;
  userCode: string;
  verificationUrl: string;
  expiresInSeconds: number;
  pollIntervalSeconds: number;
}): Promise<BellResult<string>> =>
{
  const startMs = params.context.now().getTime();
  let intervalSeconds = params.pollIntervalSeconds;

  for (;;)
  {
    await waitForSeconds(intervalSeconds);

    const answer = await params.context.registry.tokens.pollDeviceLogin({ deviceCode: params.deviceCode });

    if (answer.success)
    {
      return { success: true, value: answer.value.secret };
    }

    if (answer.error.code === 'rate-limited')
    {
      intervalSeconds += params.pollIntervalSeconds;
    }
    else if (answer.error.code !== 'device-code-pending')
    {
      return answer;
    }

    const elapsedSeconds = (params.context.now().getTime() - startMs) / 1000;

    if (elapsedSeconds >= params.expiresInSeconds)
    {
      return {
        success: false,
        error: buildDeviceCodeExpiredError({
          userCode: params.userCode,
          verificationUrl: params.verificationUrl,
          expiresInSeconds: params.expiresInSeconds,
        }),
      };
    }
  }
};

export const loginCommand: Command<'login', LoginResult> = {
  run: async (input, context) =>
  {
    void input;

    for (const name of registryTokenNames)
    {
      if (findEnvironmentToken(context.env, name) !== null)
      {
        context.report({ kind: 'notice', text: environmentTokenNotices[name] });
      }
    }

    const device = await context.registry.tokens.startDeviceLogin({});

    if (!device.success)
    {
      return device;
    }

    context.report({
      kind: 'device-code',
      userCode: device.value.userCode,
      verificationUrl: device.value.verificationUrl,
    });
    context.report({ kind: 'activity', label: 'Waiting for the approval of the code', progress: null });

    const secret = await pollDeviceLoginSecret({
      context: context,
      deviceCode: device.value.deviceCode,
      userCode: device.value.userCode,
      verificationUrl: device.value.verificationUrl,
      expiresInSeconds: device.value.expiresInSeconds,
      pollIntervalSeconds: device.value.pollIntervalSeconds,
    });

    if (!secret.success)
    {
      return secret;
    }

    const saved = await context.credentials.saveToken({ registryUrl: context.registryUrl, token: secret.value });

    if (!saved.success)
    {
      return saved;
    }

    const client = openTokenClient({
      registryUrl: context.registryUrl,
      fetch: context.fetch,
      token: secret.value,
    });
    const account = await client.auth.getAccount({});

    if (!account.success)
    {
      context.report({
        kind: 'notice',
        text: `The token is stored for ${context.registryUrl}, but the registry did not show its account.`,
      });

      return account;
    }

    return { success: true, value: { registryUrl: context.registryUrl, githubLogin: account.value.githubLogin } };
  },
  blocks: (result) =>
  {
    return [
      buildStatus({
        state: 'done',
        title: `Logged in as ${result.githubLogin}`,
        lines: [buildAside(result.registryUrl)],
      }),
    ];
  },
};
