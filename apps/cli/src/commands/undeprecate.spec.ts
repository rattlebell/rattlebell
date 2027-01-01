import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { BellError, BellResult } from '@rattlebell/contract/errors';

import { buildJsonAnswer, fakeRegistry } from '@rattlebell/contract/client.fixtures';
import { publishRoutes } from '@rattlebell/contract/routes/publish';

import type { UndeprecateResult } from './undeprecate.ts';

import { addPrivatePackageHint } from '../private-packages/missing-package.ts';
import { buildFakeRegistrySpecContext, SPEC_LOGIN_CALL, SPEC_REGISTRY_URL } from '../testing/command-context.ts';
import { buildSpecPackageDocument } from '../testing/dependency-commands.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { serveSpecMemberScopes } from '../testing/private-packages.ts';
import { undeprecateCommand } from './undeprecate.ts';

const DEPRECATION_PATH = '/api/v1/packages/acme__http/deprecation';
const UNDEPRECATE_ROUTE = `DELETE ${DEPRECATION_PATH}`;
const DOCUMENT_ROUTE = 'GET /api/v1/packages/acme__http/document';

const undeprecated = publishRoutes.undeprecateVersions.response.parse({
  name: 'acme__http',
  versions: ['1.0.0', '1.1.0', '1.2.0'],
  deprecation: null,
});

const unknownError: BellError = { code: 'not-found', message: 'Nothing here.', fix: 'Check the name.' };

const runSpecUndeprecate = (argument: string): Promise<BellResult<UndeprecateResult>> =>
{
  const spec = buildFakeRegistrySpecContext({ token: 'bell_cli_secret' });

  return undeprecateCommand.run({ options: {}, positionals: [argument] }, spec.context);
};

beforeEach(() =>
{
  // fakeRegistry records no query.
  vi.spyOn(fakeRegistry, 'fetch');
  serveSpecMemberScopes([]);
});

afterEach(() =>
{
  vi.restoreAllMocks();
  fakeRegistry.reset();
});

describe('bell undeprecate', () =>
{
  it.each([
    { argument: '@acme/http', query: '' },
    { argument: 'acme__http@<2', query: '?range=%3C2' },
  ])('takes back the deprecation of $argument through the route, and answers its answer', async (example) =>
  {
    fakeRegistry.answerRoute(UNDEPRECATE_ROUTE, [buildJsonAnswer(200, undeprecated)]);

    expect(await runSpecUndeprecate(example.argument)).toEqual({ success: true, value: undeprecated });
    expect(fakeRegistry.fetch).toHaveBeenCalledExactlyOnceWith(
      `${SPEC_REGISTRY_URL}${DEPRECATION_PATH}${example.query}`,
      expect.objectContaining({ method: 'DELETE' }),
    );
  });

  it('answers version-unsatisfied when the range reaches no version', async () =>
  {
    fakeRegistry.answerRoute(UNDEPRECATE_ROUTE, [buildJsonAnswer(200, { ...undeprecated, versions: [] })]);

    expect(await runSpecUndeprecate('@acme/http@^9')).toMatchObject({
      success: false,
      error: { code: 'version-unsatisfied' },
    });
  });

  it('answers not-implemented for a registry without the route that holds the package', async () =>
  {
    fakeRegistry.answerRoute(UNDEPRECATE_ROUTE, [buildJsonAnswer(404, unknownError)]);
    fakeRegistry.answerRoute(DOCUMENT_ROUTE, [
      buildJsonAnswer(200, buildSpecPackageDocument('acme__http', ['1.0.0'])),
    ]);

    expect(await runSpecUndeprecate('@acme/http')).toEqual({
      success: false,
      error: {
        code: 'not-implemented',
        message: `The registry ${SPEC_REGISTRY_URL} takes no deprecations yet, so nothing changed.`,
        fix: 'It holds no deprecation to take back either. Try again after an update of the registry.',
      },
    });
  });

  it('passes on the not-found of an unknown package', async () =>
  {
    fakeRegistry.answerRoute(UNDEPRECATE_ROUTE, [buildJsonAnswer(404, unknownError)]);
    fakeRegistry.answerRoute(DOCUMENT_ROUTE, [buildJsonAnswer(404, unknownError)]);

    expect(await runSpecUndeprecate('@acme/http')).toEqual({
      success: false,
      error: addPrivatePackageHint(unknownError, SPEC_LOGIN_CALL),
    });
  });

  it('names the count of the versions, or a single one by its number, in both forms', () =>
  {
    const single = { ...undeprecated, versions: undeprecated.versions.slice(0, 1) };

    expect(drawSpecResult(undeprecateCommand, undeprecated)).toEqual({
      person: `
  ✓ Took back the deprecation of 3 versions of @acme/http
`,
      plain: `Took back the deprecation of 3 versions of @acme/http
`,
    });
    expect(drawSpecResult(undeprecateCommand, single).plain).toBe(
      'Took back the deprecation of @acme/http 1.0.0\n',
    );
  });
});
