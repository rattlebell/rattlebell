import { afterEach, describe, expect, it } from 'vitest';

import type { BellError, BellResult } from '@rattlebell/contract/errors';

import { buildJsonAnswer, fakeRegistry } from '@rattlebell/contract/client.fixtures';
import { packageNameSchema } from '@rattlebell/contract/names';

import { buildFakeRegistrySpecContext, SPEC_REGISTRY_URL } from '../testing/command-context.ts';
import { buildSpecPackageDocument } from '../testing/dependency-commands.ts';
import { explainPackageRouteNotFound, explainRouteNotFound } from './missing-route.ts';

const DOCUMENT_ROUTE = 'GET /api/v1/packages/acme__http/document';

const notFound: BellError = { code: 'not-found', message: 'Nothing here.', fix: 'Check the name.' };
const notOwned: BellError = { code: 'scope-not-owned', message: 'Not yours.', fix: 'Ask the owner.' };

const missingRoute = {
  context: buildFakeRegistrySpecContext({}).context,
  name: packageNameSchema.parse('acme__http'),
  lack: 'serves no advisories yet',
  fix: 'Wait.',
};

const missingRouteResult = {
  success: false,
  error: {
    code: 'not-implemented',
    message: `The registry ${SPEC_REGISTRY_URL} serves no advisories yet.`,
    fix: 'Wait.',
  },
};

const passedAnswers: { label: string; answer: BellResult<string>; }[] = [
  { label: 'a success', answer: { success: true, value: 'here' } },
  { label: 'another error', answer: { success: false, error: notOwned } },
];

afterEach(() =>
{
  fakeRegistry.reset();
});

describe('explainRouteNotFound', () =>
{
  it('takes not-found as a missing route', () =>
  {
    expect(explainRouteNotFound({ success: false, error: notFound }, missingRoute)).toEqual(missingRouteResult);
  });

  it.each(passedAnswers)('passes $label through', ({ answer }) =>
  {
    expect(explainRouteNotFound(answer, missingRoute)).toEqual(answer);
  });
});

describe('explainPackageRouteNotFound', () =>
{
  it('takes not-found as a missing route once the registry holds the package', async () =>
  {
    fakeRegistry.answerRoute(DOCUMENT_ROUTE, [buildJsonAnswer(200, buildSpecPackageDocument('acme__http', ['1.0.0']))]);

    expect(await explainPackageRouteNotFound({ success: false, error: notFound }, missingRoute))
      .toEqual(missingRouteResult);
  });

  it('passes on why the document does not load, such as an unknown package', async () =>
  {
    const documentError: BellError = { ...notFound, message: 'No package acme__http.' };

    fakeRegistry.answerRoute(DOCUMENT_ROUTE, [buildJsonAnswer(404, documentError)]);

    expect(await explainPackageRouteNotFound({ success: false, error: notFound }, missingRoute))
      .toEqual({ success: false, error: documentError });
  });

  it.each(passedAnswers)('passes $label through without a request', async ({ answer }) =>
  {
    expect(await explainPackageRouteNotFound(answer, missingRoute)).toEqual(answer);
    expect(fakeRegistry.requests).toEqual([]);
  });
});
