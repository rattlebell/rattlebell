import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { MockInstance } from 'vitest';

import { bellErrorStatus } from '@rattlebell/contract/errors';
import { packageNameSchema } from '@rattlebell/contract/names';
import { versionSchema } from '@rattlebell/contract/versions';

import type { CommandEvent } from '../command.ts';
import type { UnpublishResult } from './unpublish.ts';

import { createPackageStore } from '../lib/store.ts';
import { buildSpecCommandContextFromFetch } from '../testing/command-context.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { unpublishCommand } from './unpublish.ts';

const REGISTRY_URL = 'https://rattlebell.test';
const CLI_TOKEN = 'bell_cli_secret';
const USAGE_FIX =
  'Run `bell unpublish <name>@<version>` with one package version, written as @acme/file_path@1.0.0 or as acme__file_path@1.0.0.';

type RecordedRequest = {
  method: string | null;
  url: string;
  authorization: string | null;
};

// Answers every request with respond(), and records the method, the URL, and the authorization of each one.
const buildRecordingFetch = (respond: () => Response): { fetch: typeof fetch; requests: RecordedRequest[]; } =>
{
  const requests: RecordedRequest[] = [];

  return {
    fetch: (input, init) =>
    {
      requests.push({
        method: init?.method ?? null,
        url: input instanceof Request ? input.url : input.toString(),
        authorization: new Headers(init?.headers).get('authorization'),
      });

      return Promise.resolve(respond());
    },
    requests: requests,
  };
};

const unpublishedAnswer = (): Response =>
{
  return Response.json({ name: 'acme__file_path', version: '1.0.0', state: 'unpublished' });
};

const answerWithError = (params: { error: BellError; status: number; }): Response =>
{
  return Response.json(params.error, { status: params.status });
};

type SpecRun = {
  result: BellResult<UnpublishResult>;
  requests: RecordedRequest[];
};

const runSpecUnpublish = async (params: {
  positionals: string[];
  token: string | null;
  respond: () => Response;
}): Promise<SpecRun> =>
{
  const recording = buildRecordingFetch(params.respond);
  const events: CommandEvent[] = [];
  const context = buildSpecCommandContextFromFetch({
    cwd: '/project',
    env: {},
    registryUrl: REGISTRY_URL,
    fetch: recording.fetch,
    store: createPackageStore('/nowhere/store'),
    token: params.token,
    report: (event) =>
    {
      events.push(event);
    },
  });

  const result = await unpublishCommand.run({ options: {}, positionals: params.positionals }, context);

  expect(events).toEqual([]);

  return { result: result, requests: recording.requests };
};

let terminalSpies: MockInstance[] = [];

beforeEach(() =>
{
  terminalSpies = [
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true),
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true),
    vi.spyOn(console, 'log').mockImplementation(() => undefined),
    vi.spyOn(console, 'info').mockImplementation(() => undefined),
    vi.spyOn(console, 'warn').mockImplementation(() => undefined),
    vi.spyOn(console, 'error').mockImplementation(() => undefined),
    vi.spyOn(console, 'debug').mockImplementation(() => undefined),
  ];
});

afterEach(() =>
{
  try
  {
    for (const spy of terminalSpies)
    {
      expect(spy).not.toHaveBeenCalled();
    }
  }
  finally
  {
    for (const spy of terminalSpies)
    {
      spy.mockRestore();
    }
  }
});

describe('unpublishCommand', () =>
{
  it.each(['acme__file_path@1.0.0', '@acme/file_path@1.0.0'])(
    'unpublishes %s through the route of its crate name and answers its name and version',
    async (argument) =>
    {
      const run = await runSpecUnpublish({ positionals: [argument], token: CLI_TOKEN, respond: unpublishedAnswer });

      expect(run.result).toEqual({ success: true, value: { name: 'acme__file_path', version: '1.0.0' } });
      expect(run.requests).toEqual([
        {
          method: 'DELETE',
          url: `${REGISTRY_URL}/api/v1/packages/acme__file_path/versions/1.0.0`,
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

  it('refuses no argument as invalid-request with no request', async () =>
  {
    const run = await runSpecUnpublish({ positionals: [], token: CLI_TOKEN, respond: unpublishedAnswer });

    expect(run.result).toEqual({
      success: false,
      error: {
        code: 'invalid-request',
        message:
          'The command takes exactly one package version as <name>@<version>, and got none; the usage is `bell unpublish <name>@<version>`.',
        fix: USAGE_FIX,
      },
    });
    expect(run.requests).toEqual([]);
  });

  it('refuses two arguments as invalid-request with no request', async () =>
  {
    const run = await runSpecUnpublish({
      positionals: ['acme__file_path@1.0.0', 'acme__file_path@2.0.0'],
      token: CLI_TOKEN,
      respond: unpublishedAnswer,
    });

    expect(run.result).toEqual({
      success: false,
      error: {
        code: 'invalid-request',
        message:
          'The command takes exactly one package version as <name>@<version>, and got 2: acme__file_path@1.0.0 acme__file_path@2.0.0; the usage is `bell unpublish <name>@<version>`.',
        fix: USAGE_FIX,
      },
    });
    expect(run.requests).toEqual([]);
  });

  it.each(['acme__file_path', '@acme/file_path'])(
    'refuses %s as invalid-request, naming that it has no version, with no request',
    async (argument) =>
    {
      const run = await runSpecUnpublish({ positionals: [argument], token: CLI_TOKEN, respond: unpublishedAnswer });

      expect(run.result).toEqual({
        success: false,
        error: {
          code: 'invalid-request',
          message: `The argument "${argument}" names no version.`,
          fix: USAGE_FIX,
        },
      });
      expect(run.requests).toEqual([]);
    },
  );

  it('refuses a version that is not semver as invalid-request with no request', async () =>
  {
    const run = await runSpecUnpublish({
      positionals: ['acme__file_path@1.0'],
      token: CLI_TOKEN,
      respond: unpublishedAnswer,
    });

    expect(run.result).toEqual({
      success: false,
      error: {
        code: 'invalid-request',
        message: 'The version "1.0" is not a semantic version.',
        fix: USAGE_FIX,
      },
    });
    expect(run.requests).toEqual([]);
  });

  it('refuses a name that is not a package name as invalid-package-name with no request', async () =>
  {
    const run = await runSpecUnpublish({
      positionals: ['file-path@1.0.0'],
      token: CLI_TOKEN,
      respond: unpublishedAnswer,
    });

    expect(run.result).toEqual({
      success: false,
      error: {
        code: 'invalid-package-name',
        message: 'The package name "file-path" is not letters and digits in segments joined by single underscores.',
        fix:
          'Use lower-case letters and digits in segments joined by single underscores, such as file_path. Write a scoped name as @scope/name, which is the crate scope__name.',
      },
    });
    expect(run.requests).toEqual([]);
  });

  it('passes the unpublish-window-closed answer of the registry on as its error', async () =>
  {
    const windowClosedError: BellError = {
      code: 'unpublish-window-closed',
      message: 'The window to unpublish acme__file_path 1.0.0 is closed.',
      fix: 'Publish a new version, such as 1.0.1, instead of withdrawing 1.0.0.',
    };

    const run = await runSpecUnpublish({
      positionals: ['acme__file_path@1.0.0'],
      token: CLI_TOKEN,
      respond: () =>
      {
        return answerWithError({
          error: windowClosedError,
          status: bellErrorStatus['unpublish-window-closed'],
        });
      },
    });

    expect(run.result).toEqual({ success: false, error: windowClosedError });
    expect(run.requests).toHaveLength(1);
  });

  it('passes the unpublish-has-dependents answer of the registry on as its error', async () =>
  {
    const hasDependentsError: BellError = {
      code: 'unpublish-has-dependents',
      message: 'The version acme__file_path 1.0.0 is a dependency of other packages.',
      fix: 'Withdraw those packages first, then run the command again.',
    };

    const run = await runSpecUnpublish({
      positionals: ['acme__file_path@1.0.0'],
      token: CLI_TOKEN,
      respond: () =>
      {
        return answerWithError({
          error: hasDependentsError,
          status: bellErrorStatus['unpublish-has-dependents'],
        });
      },
    });

    expect(run.result).toEqual({ success: false, error: hasDependentsError });
    expect(run.requests).toHaveLength(1);
  });

  it('refuses a missing token as not-logged-in with the login in its fix, and sends no request', async () =>
  {
    const run = await runSpecUnpublish({
      positionals: ['@acme/file_path@1.0.0'],
      token: null,
      respond: unpublishedAnswer,
    });

    expect(run.result).toEqual({
      success: false,
      error: {
        code: 'not-logged-in',
        message: `No token is available for the registry ${REGISTRY_URL}.`,
        fix:
          `Run \`bell login --registry ${REGISTRY_URL}\`, or set RATTLEBELL_TOKEN to a token of kind cli, then run \`bell unpublish @acme/file_path@1.0.0\` again.`,
      },
    });
    expect(run.requests).toEqual([]);
  });

  it('succeeds for a repeated unpublish of a version the registry already withdrew', async () =>
  {
    const first = await runSpecUnpublish({
      positionals: ['acme__file_path@1.0.0'],
      token: CLI_TOKEN,
      respond: unpublishedAnswer,
    });
    const second = await runSpecUnpublish({
      positionals: ['acme__file_path@1.0.0'],
      token: CLI_TOKEN,
      respond: unpublishedAnswer,
    });

    expect(first.result).toEqual({ success: true, value: { name: 'acme__file_path', version: '1.0.0' } });
    expect(second.result).toEqual({ success: true, value: { name: 'acme__file_path', version: '1.0.0' } });
    expect(second.requests).toHaveLength(1);
  });
});
