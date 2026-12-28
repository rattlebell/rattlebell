import { afterEach, describe, expect, it } from 'vitest';

import type { BellError, BellResult } from '@rattlebell/contract/errors';

import { buildJsonAnswer, fakeRegistry } from '@rattlebell/contract/client.fixtures';
import { bellErrorStatus } from '@rattlebell/contract/errors';
import { packageNameSchema } from '@rattlebell/contract/names';
import { versionSchema } from '@rattlebell/contract/versions';

import type { UnpublishResult } from './unpublish.ts';

import { buildFakeRegistrySpecContext } from '../testing/command-context.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { unpublishCommand } from './unpublish.ts';

const CLI_TOKEN = 'bell_cli_secret';
const UNPUBLISH_ROUTE = 'DELETE /api/v1/packages/acme__file_path/versions/1.0.0';

const unpublishedAnswer = buildJsonAnswer(200, { name: 'acme__file_path', version: '1.0.0', state: 'unpublished' });

const runSpecUnpublish = (argument: string): Promise<BellResult<UnpublishResult>> =>
{
  const spec = buildFakeRegistrySpecContext({ token: CLI_TOKEN });

  return unpublishCommand.run({ options: {}, positionals: [argument] }, spec.context);
};

afterEach(() =>
{
  fakeRegistry.reset();
});

describe('unpublishCommand', () =>
{
  it.each(['acme__file_path@1.0.0', '@acme/file_path@1.0.0'])(
    'unpublishes %s through the route of its crate name and answers its name and version',
    async (argument) =>
    {
      fakeRegistry.answerRoute(UNPUBLISH_ROUTE, [unpublishedAnswer]);

      expect(await runSpecUnpublish(argument)).toEqual({
        success: true,
        value: { name: 'acme__file_path', version: '1.0.0' },
      });
      expect(fakeRegistry.requests).toEqual([
        {
          method: 'DELETE',
          path: '/api/v1/packages/acme__file_path/versions/1.0.0',
          authorization: `Bearer ${CLI_TOKEN}`,
        },
      ]);
    },
  );

  it('names the version and that its number stays taken in both forms', () =>
  {
    const result = { name: packageNameSchema.parse('acme__file_path'), version: versionSchema.parse('1.0.0') };

    expect(drawSpecResult(unpublishCommand, result)).toEqual({
      person: `
  ✓ Unpublished @acme/file_path 1.0.0
    Its number stays taken, so a fix needs a higher version
`,
      plain: `Unpublished @acme/file_path 1.0.0
  Its number stays taken, so a fix needs a higher version
`,
    });
  });

  it.each(['unpublish-window-closed', 'unpublish-has-dependents'] as const)(
    'passes the %s answer of the registry on as its error',
    async (code) =>
    {
      const error: BellError = {
        code: code,
        message: 'The version acme__file_path 1.0.0 cannot be unpublished.',
        fix: 'Publish a new version, such as 1.0.1, instead of withdrawing 1.0.0.',
      };

      fakeRegistry.answerRoute(UNPUBLISH_ROUTE, [buildJsonAnswer(bellErrorStatus[code], error)]);

      expect(await runSpecUnpublish('acme__file_path@1.0.0')).toEqual({ success: false, error: error });
      expect(fakeRegistry.requests).toHaveLength(1);
    },
  );

  it('succeeds for a repeated unpublish of a version the registry already withdrew', async () =>
  {
    fakeRegistry.answerRoute(UNPUBLISH_ROUTE, [unpublishedAnswer]);

    const first = await runSpecUnpublish('acme__file_path@1.0.0');
    const second = await runSpecUnpublish('acme__file_path@1.0.0');

    expect(first).toEqual({ success: true, value: { name: 'acme__file_path', version: '1.0.0' } });
    expect(second).toEqual(first);
    expect(fakeRegistry.requests).toHaveLength(2);
  });
});
