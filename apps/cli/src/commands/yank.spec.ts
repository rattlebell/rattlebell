import { afterEach, describe, expect, it } from 'vitest';

import type { BellError, BellResult } from '@rattlebell/contract/errors';

import { buildJsonAnswer, fakeRegistry } from '@rattlebell/contract/client.fixtures';
import { bellErrorStatus } from '@rattlebell/contract/errors';
import { yankedVersionSchema } from '@rattlebell/contract/package-document';

import type { YankResult } from './yank.ts';

import { createCredentialsStore } from '../lib/credentials.ts';
import { buildFakeRegistrySpecContext, countTerminalWrites, SPEC_REGISTRY_URL } from '../testing/command-context.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { yankCommand } from './yank.ts';

const CLI_TOKEN = 'bell_cli_secret';
const YANK_ROUTE = 'POST /api/v1/packages/acme__file_path/versions/1.0.0/yank';
const MESSAGE = 'Corrupts paths on Windows; take 1.0.1.';

const yanked = yankedVersionSchema.parse({
  name: 'acme__file_path',
  version: '1.0.0',
  yank: { message: MESSAGE, yankedAt: '2026-01-01T00:00:00.000Z' },
});

const runSpecYank = (params: {
  positionals: string[];
  message: string | null;
  token: string | null;
}): Promise<BellResult<YankResult>> =>
{
  const spec = buildFakeRegistrySpecContext({
    env: {},
    token: params.token,
    credentials: createCredentialsStore('/nowhere/credentials.json'),
  });

  return yankCommand.run({ options: { message: params.message }, positionals: params.positionals }, spec.context);
};

afterEach(() =>
{
  fakeRegistry.reset();
});

describe('bell yank', () =>
{
  it('yanks the version with the message through the route of its crate name, and answers the yanked version', async () =>
  {
    fakeRegistry.answerRoute(YANK_ROUTE, [buildJsonAnswer(200, yanked)]);

    const result = await runSpecYank({ positionals: ['@acme/file_path@1.0.0'], message: MESSAGE, token: CLI_TOKEN });

    expect(result).toEqual({ success: true, value: yanked });
    expect(fakeRegistry.requests).toEqual([
      {
        method: 'POST',
        path: '/api/v1/packages/acme__file_path/versions/1.0.0/yank',
        authorization: `Bearer ${CLI_TOKEN}`,
      },
    ]);
  });

  it('refuses a missing message as invalid-request naming the option, before it reads the argument', async () =>
  {
    const result = await runSpecYank({ positionals: [], message: null, token: null });

    expect(result).toEqual({
      success: false,
      error: {
        code: 'invalid-request',
        message: 'bell yank needs the option --message, which tells each user of the version why it is yanked.',
        fix:
          'Run it as `bell yank <name>@<version> --message <message>`, for instance `bell yank @acme/file_path@1.2.0 --message "Corrupts paths on Windows; take 1.2.1."`.',
      },
    });
    expect(fakeRegistry.requests).toEqual([]);
  });

  it('refuses an argument without a version as invalid-request with the usage of bell yank, and sends no request', async () =>
  {
    const result = await runSpecYank({ positionals: ['acme__file_path'], message: MESSAGE, token: CLI_TOKEN });

    expect(result).toEqual({
      success: false,
      error: {
        code: 'invalid-request',
        message: 'The argument "acme__file_path" names no version.',
        fix:
          'Run `bell yank <name>@<version> --message <message>` with one package version, written as @acme/file_path@1.0.0 or as acme__file_path@1.0.0.',
      },
    });
    expect(fakeRegistry.requests).toEqual([]);
  });

  it('refuses a missing token as not-logged-in, with the message as a placeholder of the command to run again', async () =>
  {
    const result = await runSpecYank({ positionals: ['acme__file_path@1.0.0'], message: MESSAGE, token: null });

    expect(result).toEqual({
      success: false,
      error: {
        code: 'not-logged-in',
        message: `No token is available for the registry ${SPEC_REGISTRY_URL}.`,
        fix:
          `Run \`bell login --registry ${SPEC_REGISTRY_URL}\`, or set RATTLEBELL_TOKEN to a token of kind cli, then run \`bell yank @acme/file_path@1.0.0 --message <message>\` again.`,
      },
    });
    expect(fakeRegistry.requests).toEqual([]);
  });

  it.each<[string, BellError]>([
    [
      'the refusal of the message',
      {
        code: 'invalid-request',
        message: 'The message holds a line break, a control character, or a formatting character.',
        fix: 'Write the message in one line.',
      },
    ],
    [
      'the refusal of a ci token',
      {
        code: 'token-kind-refused',
        message: 'A token of kind ci cannot yank.',
        fix: 'Log in with bell login.',
      },
    ],
  ])('passes %s of the registry on as its error', async (_case, error) =>
  {
    fakeRegistry.answerRoute(YANK_ROUTE, [buildJsonAnswer(bellErrorStatus[error.code] ?? 500, error)]);

    const result = await runSpecYank({ positionals: ['acme__file_path@1.0.0'], message: MESSAGE, token: CLI_TOKEN });

    expect(result).toEqual({ success: false, error: error });
    expect(fakeRegistry.requests).toHaveLength(1);
  });

  it('writes nothing to the terminal', async () =>
  {
    fakeRegistry.answerRoute(YANK_ROUTE, [buildJsonAnswer(200, yanked)]);

    const writes = await countTerminalWrites(() =>
    {
      return runSpecYank({ positionals: ['acme__file_path@1.0.0'], message: MESSAGE, token: CLI_TOKEN });
    });

    expect(writes).toBe(0);
  });

  it('names the package by its display name, the version, and the message in both forms', () =>
  {
    expect(drawSpecResult(yankCommand, yanked)).toEqual({
      person: `
  ✓ Yanked @acme/file_path 1.0.0
    ${MESSAGE}
    A project that locks it still installs it, a new install does not
`,
      plain: `Yanked @acme/file_path 1.0.0
  ${MESSAGE}
  A project that locks it still installs it, a new install does not
`,
    });
  });
});
