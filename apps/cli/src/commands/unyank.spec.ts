import { afterEach, describe, expect, it } from 'vitest';

import type { BellError, BellResult } from '@rattlebell/contract/errors';

import { buildJsonAnswer, fakeRegistry } from '@rattlebell/contract/client.fixtures';
import { bellErrorStatus } from '@rattlebell/contract/errors';
import { packageNameSchema } from '@rattlebell/contract/names';
import { versionSchema } from '@rattlebell/contract/versions';

import type { UnyankResult } from './unyank.ts';

import { createCredentialsStore } from '../lib/credentials.ts';
import { buildFakeRegistrySpecContext, countTerminalWrites, SPEC_REGISTRY_URL } from '../testing/command-context.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { unyankCommand } from './unyank.ts';

const CLI_TOKEN = 'bell_cli_secret';
const UNYANK_ROUTE = 'DELETE /api/v1/packages/acme__file_path/versions/1.0.0/yank';

const unyankedAnswer = { name: 'acme__file_path', version: '1.0.0', yank: null };

const runSpecUnyank = (params: { positionals: string[]; token: string | null; }): Promise<BellResult<UnyankResult>> =>
{
  const spec = buildFakeRegistrySpecContext({
    env: {},
    token: params.token,
    credentials: createCredentialsStore('/nowhere/credentials.json'),
  });

  return unyankCommand.run({ options: {}, positionals: params.positionals }, spec.context);
};

afterEach(() =>
{
  fakeRegistry.reset();
});

describe('bell unyank', () =>
{
  it('takes the yank back through the route of the crate name, and answers the name and the version', async () =>
  {
    fakeRegistry.answerRoute(UNYANK_ROUTE, [buildJsonAnswer(200, unyankedAnswer)]);

    const result = await runSpecUnyank({ positionals: ['@acme/file_path@1.0.0'], token: CLI_TOKEN });

    expect(result).toEqual({ success: true, value: { name: 'acme__file_path', version: '1.0.0' } });
    expect(fakeRegistry.requests).toEqual([
      {
        method: 'DELETE',
        path: '/api/v1/packages/acme__file_path/versions/1.0.0/yank',
        authorization: `Bearer ${CLI_TOKEN}`,
      },
    ]);
  });

  it('refuses two arguments as invalid-request with the usage of bell unyank, and sends no request', async () =>
  {
    const result = await runSpecUnyank({
      positionals: ['acme__file_path@1.0.0', 'acme__file_path@2.0.0'],
      token: CLI_TOKEN,
    });

    expect(result).toEqual({
      success: false,
      error: {
        code: 'invalid-request',
        message:
          'The command takes exactly one package version as <name>@<version>, and got 2: acme__file_path@1.0.0 acme__file_path@2.0.0; the usage is `bell unyank <name>@<version>`.',
        fix:
          'Run `bell unyank <name>@<version>` with one package version, written as @acme/file_path@1.0.0 or as acme__file_path@1.0.0.',
      },
    });
    expect(fakeRegistry.requests).toEqual([]);
  });

  it('refuses a missing token as not-logged-in with the command to run again, and sends no request', async () =>
  {
    const result = await runSpecUnyank({ positionals: ['acme__file_path@1.0.0'], token: null });

    expect(result).toEqual({
      success: false,
      error: {
        code: 'not-logged-in',
        message: `No token is available for the registry ${SPEC_REGISTRY_URL}.`,
        fix:
          `Run \`bell login --registry ${SPEC_REGISTRY_URL}\`, or set RATTLEBELL_TOKEN to a token of kind cli, then run \`bell unyank @acme/file_path@1.0.0\` again.`,
      },
    });
    expect(fakeRegistry.requests).toEqual([]);
  });

  it('passes the refusal of the registry on as its error', async () =>
  {
    const error: BellError = {
      code: 'not-found',
      message: 'No version 1.0.0 of acme__file_path is published.',
      fix: 'Check the version with bell info.',
    };

    fakeRegistry.answerRoute(UNYANK_ROUTE, [buildJsonAnswer(bellErrorStatus['not-found'], error)]);

    const result = await runSpecUnyank({ positionals: ['acme__file_path@1.0.0'], token: CLI_TOKEN });

    expect(result).toEqual({ success: false, error: error });
    expect(fakeRegistry.requests).toHaveLength(1);
  });

  it('writes nothing to the terminal', async () =>
  {
    fakeRegistry.answerRoute(UNYANK_ROUTE, [buildJsonAnswer(200, unyankedAnswer)]);

    const writes = await countTerminalWrites(() =>
    {
      return runSpecUnyank({ positionals: ['acme__file_path@1.0.0'], token: CLI_TOKEN });
    });

    expect(writes).toBe(0);
  });

  it('names the package by its display name and the version in both forms', () =>
  {
    const unyanked = { name: packageNameSchema.parse('acme__file_path'), version: versionSchema.parse('1.0.0') };

    expect(drawSpecResult(unyankCommand, unyanked)).toEqual({
      person: `
  ✓ Took back the yank of @acme/file_path 1.0.0
`,
      plain: `Took back the yank of @acme/file_path 1.0.0
`,
    });
  });
});
