import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { BellError, BellResult } from '@rattlebell/contract/errors';

import { buildJsonAnswer, fakeRegistry } from '@rattlebell/contract/client.fixtures';
import { specDeprecation } from '@rattlebell/contract/package-document.fixtures';
import { publishRoutes } from '@rattlebell/contract/routes/publish';

import type { DeprecateResult } from './deprecate.ts';

import { addPrivatePackageHint } from '../private-packages/missing-package.ts';
import { buildFakeRegistrySpecContext, SPEC_LOGIN_CALL, SPEC_REGISTRY_URL } from '../testing/command-context.ts';
import { buildSpecPackageDocument } from '../testing/dependency-commands.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { serveSpecMemberScopes } from '../testing/private-packages.ts';
import { deprecateCommand } from './deprecate.ts';

const DEPRECATION_PATH = '/api/v1/packages/acme__http/deprecation';
const DEPRECATE_ROUTE = `POST ${DEPRECATION_PATH}`;
const DOCUMENT_ROUTE = 'GET /api/v1/packages/acme__http/document';
const MESSAGE = 'No longer maintained.';

const deprecated = publishRoutes.deprecateVersions.response.parse({
  name: 'acme__http',
  versions: ['1.0.0', '1.1.0', '1.2.0'],
  deprecation: specDeprecation,
});

const unknownError: BellError = { code: 'not-found', message: 'Nothing here.', fix: 'Check the name.' };

const runSpecDeprecate = (params: {
  argument?: string;
  message?: string | null;
  successor?: string | null;
} = {}): Promise<BellResult<DeprecateResult>> =>
{
  const spec = buildFakeRegistrySpecContext({ token: 'bell_cli_secret' });

  return deprecateCommand.run(
    {
      options: {
        message: params.message === undefined ? MESSAGE : params.message,
        successor: params.successor ?? null,
      },
      positionals: [params.argument ?? '@acme/http'],
    },
    spec.context,
  );
};

beforeEach(() =>
{
  // fakeRegistry records no body.
  vi.spyOn(fakeRegistry, 'fetch');
  serveSpecMemberScopes([]);
});

afterEach(() =>
{
  vi.restoreAllMocks();
  fakeRegistry.reset();
});

describe('bell deprecate', () =>
{
  it.each([
    {
      label: 'every version of a package',
      input: {},
      body: { range: null, message: MESSAGE, successor: null },
    },
    {
      label: 'a range with a successor in any case',
      input: { argument: 'acme__http@<2', successor: '@Acme/Fetch' },
      body: { range: '<2', message: MESSAGE, successor: 'acme__fetch' },
    },
  ])('sends $label to the route of the crate name, and answers its answer', async ({ input, body }) =>
  {
    fakeRegistry.answerRoute(DEPRECATE_ROUTE, [buildJsonAnswer(200, deprecated)]);

    expect(await runSpecDeprecate(input)).toEqual({ success: true, value: deprecated });
    expect(fakeRegistry.fetch).toHaveBeenCalledExactlyOnceWith(
      `${SPEC_REGISTRY_URL}${DEPRECATION_PATH}`,
      expect.objectContaining({ method: 'POST', body: JSON.stringify(body) }),
    );
  });

  it('refuses a missing message as invalid-request naming the option', async () =>
  {
    expect(await runSpecDeprecate({ message: null })).toEqual({
      success: false,
      error: {
        code: 'invalid-request',
        message:
          'bell deprecate needs the option --message, which tells each user of the package why not to use it any more.',
        fix:
          'Run it as `bell deprecate <name>[@<range>] --message <text> [--successor <name>]`, for instance `bell deprecate @acme/http --message "No longer maintained." --successor @acme/fetch`.',
      },
    });
    expect(fakeRegistry.requests).toEqual([]);
  });

  it.each([
    {
      label: 'a message that is too long',
      input: { message: 'a'.repeat(301) },
      message: 'The option --message is longer than 300 characters.',
      fix: 'Write the message as one line of visible text with at most 300 characters, then run the command again.',
    },
    {
      label: 'an empty message',
      input: { message: ' ' },
      message: 'The option --message holds no visible character.',
      fix: 'Write the message as one line of visible text with at most 300 characters, then run the command again.',
    },
    {
      label: 'the package as its own successor',
      input: { successor: 'ACME__http' },
      message: 'The option --successor is the deprecated package itself.',
      fix:
        'Name another package after --successor, or leave the option out when no package takes its place, then run the command again.',
    },
  ])('refuses $label, and sends no request', async ({ input, message, fix }) =>
  {
    expect(await runSpecDeprecate(input)).toEqual({
      success: false,
      error: { code: 'invalid-request', message: message, fix: fix },
    });
    expect(fakeRegistry.requests).toEqual([]);
  });

  it('refuses a successor that is no package name as invalid-package-name, and sends no request', async () =>
  {
    expect(await runSpecDeprecate({ successor: 'acme-fetch' })).toMatchObject({
      success: false,
      error: { code: 'invalid-package-name' },
    });
    expect(fakeRegistry.requests).toEqual([]);
  });

  it.each([
    {
      argument: '@acme/http@^9',
      message: 'The package @acme/http has no published version in the range ^9, so nothing changed.',
      fix: '`bell info @acme/http` lists its versions. Run the command again with a range that holds a published one.',
    },
    {
      argument: '@acme/http',
      message: 'The package @acme/http has no published version, so nothing changed.',
      fix: '`bell info @acme/http` lists its versions.',
    },
  ])('answers version-unsatisfied when $argument reaches no version', async ({ argument, message, fix }) =>
  {
    fakeRegistry.answerRoute(DEPRECATE_ROUTE, [buildJsonAnswer(200, { ...deprecated, versions: [] })]);

    expect(await runSpecDeprecate({ argument: argument })).toEqual({
      success: false,
      error: { code: 'version-unsatisfied', message: message, fix: fix },
    });
  });

  it('answers not-implemented for a registry without the route that holds the package', async () =>
  {
    fakeRegistry.answerRoute(DEPRECATE_ROUTE, [buildJsonAnswer(404, unknownError)]);
    fakeRegistry.answerRoute(DOCUMENT_ROUTE, [
      buildJsonAnswer(200, buildSpecPackageDocument('acme__http', ['1.0.0'])),
    ]);

    expect(await runSpecDeprecate()).toEqual({
      success: false,
      error: {
        code: 'not-implemented',
        message: `The registry ${SPEC_REGISTRY_URL} takes no deprecations yet, so nothing changed.`,
        fix:
          'Say it in the README of the next version you publish, or yank a broken version with `bell yank @acme/http@<version> --message <message>`. Try again after an update of the registry.',
      },
    });
  });

  it('passes on why the document of the package does not load, such as an unknown package', async () =>
  {
    const documentError: BellError = { code: 'not-found', message: 'No package acme__http.', fix: 'Check the name.' };

    fakeRegistry.answerRoute(DEPRECATE_ROUTE, [buildJsonAnswer(404, unknownError)]);
    fakeRegistry.answerRoute(DOCUMENT_ROUTE, [buildJsonAnswer(404, documentError)]);

    expect(await runSpecDeprecate()).toEqual({
      success: false,
      error: addPrivatePackageHint(documentError, SPEC_LOGIN_CALL),
    });
  });

  it('names the count of the versions, the message, and the successor in both forms', () =>
  {
    expect(drawSpecResult(deprecateCommand, deprecated)).toEqual({
      person: `
  ✓ Deprecated 3 versions of @acme/http
    No longer maintained.
    Use @acme/fetch instead
    A deprecated version still installs as before
`,
      plain: `Deprecated 3 versions of @acme/http
  No longer maintained.
  Use @acme/fetch instead
  A deprecated version still installs as before
`,
    });
  });

  it('names a single version by its number, and no successor where there is none', () =>
  {
    const single = {
      ...deprecated,
      versions: deprecated.versions.slice(0, 1),
      deprecation: { ...specDeprecation, successor: null },
    };

    expect(drawSpecResult(deprecateCommand, single).plain).toBe(`Deprecated @acme/http 1.0.0
  No longer maintained.
  A deprecated version still installs as before
`);
  });
});
