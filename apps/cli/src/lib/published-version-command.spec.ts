import { afterEach, describe, expect, it } from 'vitest';

import type { BellError, BellResult } from '@rattlebell/contract/errors';

import { buildJsonAnswer, fakeRegistry } from '@rattlebell/contract/client.fixtures';
import { bellErrorStatus } from '@rattlebell/contract/errors';

import { buildFakeRegistrySpecContext, countTerminalWrites, SPEC_REGISTRY_URL } from '../testing/command-context.ts';
import { publishedVersionCommands } from '../testing/published-version-commands.ts';
import { runPublishedVersionCommand } from './published-version-command.ts';

const CLI_TOKEN = 'bell_cli_secret';

const buildNotLoggedInError = (commandLine: string): BellError =>
{
  return {
    code: 'not-logged-in',
    message: `No token is available for the registry ${SPEC_REGISTRY_URL}.`,
    fix:
      `Run \`bell login --registry ${SPEC_REGISTRY_URL}\`, or set RATTLEBELL_TOKEN to a token of kind cli, then run \`${commandLine}\` again.`,
  };
};

const refusal: BellError = {
  code: 'token-kind-refused',
  message: 'A token of kind ci cannot do this.',
  fix: 'Log in with bell login.',
};

afterEach(() =>
{
  fakeRegistry.reset();
});

describe('runPublishedVersionCommand', () =>
{
  const runSpecCommand = async (params: {
    request: BellResult<string>;
    token: string | null;
  }): Promise<{ result: BellResult<string>; calls: string[]; }> =>
  {
    const calls: string[] = [];
    const result = await runPublishedVersionCommand({
      request: params.request,
      formatCommandLine: (request) => `bell unpublish ${request}`,
      context: buildFakeRegistrySpecContext({ token: params.token }).context,
      callRegistry: (request) =>
      {
        calls.push(request);

        return Promise.resolve({ success: true, value: 'answered' });
      },
    });

    return { result: result, calls: calls };
  };

  it('calls the registry with the parsed request and answers its answer', async () =>
  {
    expect(await runSpecCommand({ request: { success: true, value: 'json@1.0.0' }, token: CLI_TOKEN })).toEqual({
      result: { success: true, value: 'answered' },
      calls: ['json@1.0.0'],
    });
  });

  it('answers a fault of the input before the login check, and calls no route', async () =>
  {
    const error: BellError = { code: 'invalid-request', message: 'No version.', fix: 'Name one.' };

    expect(await runSpecCommand({ request: { success: false, error: error }, token: null })).toEqual({
      result: { success: false, error: error },
      calls: [],
    });
  });

  it('refuses a missing token naming the command line to run again, and calls no route', async () =>
  {
    expect(await runSpecCommand({ request: { success: true, value: 'json@1.0.0' }, token: null })).toEqual({
      result: { success: false, error: buildNotLoggedInError('bell unpublish json@1.0.0') },
      calls: [],
    });
  });
});

describe.each(publishedVersionCommands)('$title', (command) =>
{
  it.each([
    { label: 'no argument', positionals: [] },
    { label: 'two arguments', positionals: [command.argument, command.argument] },
    { label: 'a text that is no version and no range', positionals: ['acme__file_path@latest'] },
  ])('refuses $label before the login check, and sends no request', async ({ positionals }) =>
  {
    const result = await command.run(buildFakeRegistrySpecContext({ token: null }).context, positionals);

    expect(result).toMatchObject({ success: false, error: { code: 'invalid-request' } });
    expect(fakeRegistry.requests).toEqual([]);
  });

  it('names its usage to a call without an argument', async () =>
  {
    const result = await command.run(buildFakeRegistrySpecContext({ token: CLI_TOKEN }).context, []);

    expect(result.success ? null : result.error.fix).toContain(`Run \`${command.usage}\` with one package`);
  });

  it('refuses a missing token with the command line to run again, and sends no request', async () =>
  {
    const result = await command.run(buildFakeRegistrySpecContext({ token: null }).context, [command.argument]);

    expect(result).toEqual({ success: false, error: buildNotLoggedInError(command.commandLine) });
    expect(fakeRegistry.requests).toEqual([]);
  });

  it('passes a refusal of the registry on as its error', async () =>
  {
    fakeRegistry.answerRoute(command.route, [buildJsonAnswer(bellErrorStatus['token-kind-refused'], refusal)]);

    const result = await command.run(buildFakeRegistrySpecContext({ token: CLI_TOKEN }).context, [command.argument]);

    expect(result).toEqual({ success: false, error: refusal });
    expect(fakeRegistry.requests).toHaveLength(1);
  });

  it('writes nothing to the terminal and reports no event', async () =>
  {
    fakeRegistry.answerRoute(command.route, [buildJsonAnswer(200, command.answer)]);

    const spec = buildFakeRegistrySpecContext({ token: CLI_TOKEN });
    const writes = await countTerminalWrites(async () =>
    {
      expect(await command.run(spec.context, [command.argument])).toMatchObject({ success: true });
    });

    expect(writes).toBe(0);
    expect(spec.reportedEvents).toEqual([]);
  });
});
