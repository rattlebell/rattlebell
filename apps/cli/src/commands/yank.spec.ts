import { afterEach, describe, expect, it } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';

import { buildJsonAnswer, fakeRegistry } from '@rattlebell/contract/client.fixtures';
import { yankedVersionSchema } from '@rattlebell/contract/package-document';

import type { YankResult } from './yank.ts';

import { buildFakeRegistrySpecContext } from '../testing/command-context.ts';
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
  const spec = buildFakeRegistrySpecContext({ token: params.token });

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

  it('refuses a message the route refuses before the login check, and sends no request', async () =>
  {
    const result = await runSpecYank({
      positionals: ['acme__file_path@1.0.0'],
      message: 'Corrupts paths.\nTake 1.0.1.',
      token: null,
    });

    expect(result).toMatchObject({
      success: false,
      error: {
        code: 'invalid-request',
        message: 'The option --message holds a line break, a control character, or a character that shows nothing.',
      },
    });
    expect(fakeRegistry.requests).toEqual([]);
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
