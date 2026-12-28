import { afterEach, describe, expect, it } from 'vitest';

import { buildJsonAnswer, fakeRegistry } from '@rattlebell/contract/client.fixtures';
import { packageNameSchema } from '@rattlebell/contract/names';
import { versionSchema } from '@rattlebell/contract/versions';

import { buildFakeRegistrySpecContext } from '../testing/command-context.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { unyankCommand } from './unyank.ts';

const CLI_TOKEN = 'bell_cli_secret';

afterEach(() =>
{
  fakeRegistry.reset();
});

describe('bell unyank', () =>
{
  it('takes the yank back through the route of the crate name, and answers the name and the version', async () =>
  {
    fakeRegistry.answerRoute('DELETE /api/v1/packages/acme__file_path/versions/1.0.0/yank', [
      buildJsonAnswer(200, { name: 'acme__file_path', version: '1.0.0', yank: null }),
    ]);

    const spec = buildFakeRegistrySpecContext({ token: CLI_TOKEN });
    const result = await unyankCommand.run({ options: {}, positionals: ['@acme/file_path@1.0.0'] }, spec.context);

    expect(result).toEqual({ success: true, value: { name: 'acme__file_path', version: '1.0.0' } });
    expect(fakeRegistry.requests).toEqual([
      {
        method: 'DELETE',
        path: '/api/v1/packages/acme__file_path/versions/1.0.0/yank',
        authorization: `Bearer ${CLI_TOKEN}`,
      },
    ]);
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
