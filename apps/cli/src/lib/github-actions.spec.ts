import { describe, expect, it } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';

import type { ActionsOidcRequest } from './github-actions.ts';

import { fetchActionsOidcToken, findActionsEnvironment } from './github-actions.ts';

const REQUEST_URL = 'https://pipelines.actions.test/oidc/token?api-version=2.0&run=secret_run';
const REQUEST_TOKEN = 'actions_request_token_not_for_eyes';
const OIDC_TOKEN = 'header.payload.signature';
const AUDIENCE = 'https://rattlebell.test';

type RecordedRequest = {
  url: string;
  method: string;
  headers: Record<string, string>;
};

const buildRecordingFetch = (answer: () => Promise<Response>): { fetch: typeof fetch; requests: RecordedRequest[]; } =>
{
  const requests: RecordedRequest[] = [];

  const recordingFetch = (input: string | URL | Request, init?: RequestInit): Promise<Response> =>
  {
    requests.push({
      url: input instanceof Request ? input.url : input.toString(),
      method: init?.method ?? 'GET',
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
    });

    return answer();
  };

  return { fetch: recordingFetch, requests: requests };
};

const request: ActionsOidcRequest = { url: new URL(REQUEST_URL), requestToken: REQUEST_TOKEN };

const fetchSpecOidcToken = (fetchAnswer: typeof fetch): Promise<BellResult<string>> =>
{
  return fetchActionsOidcToken({ request: request, audience: AUDIENCE, fetch: fetchAnswer });
};

describe('findActionsEnvironment', () =>
{
  it('answers job-with-oidc with the parsed URL and the request token when both request variables are set', () =>
  {
    expect(findActionsEnvironment({
      GITHUB_ACTIONS: 'true',
      ACTIONS_ID_TOKEN_REQUEST_URL: REQUEST_URL,
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: REQUEST_TOKEN,
    })).toEqual({ success: true, value: { kind: 'job-with-oidc', request: request } });
  });

  it.each([
    { ACTIONS_ID_TOKEN_REQUEST_URL: REQUEST_URL },
    { ACTIONS_ID_TOKEN_REQUEST_TOKEN: REQUEST_TOKEN },
    { ACTIONS_ID_TOKEN_REQUEST_URL: REQUEST_URL, ACTIONS_ID_TOKEN_REQUEST_TOKEN: '' },
    { ACTIONS_ID_TOKEN_REQUEST_URL: '', ACTIONS_ID_TOKEN_REQUEST_TOKEN: REQUEST_TOKEN },
  ])('answers job-without-oidc in a job when a request variable is missing or empty: %o', (requestVariables) =>
  {
    expect(findActionsEnvironment({ GITHUB_ACTIONS: 'true', ...requestVariables })).toEqual({
      success: true,
      value: { kind: 'job-without-oidc' },
    });
  });

  it.each([{}, { GITHUB_ACTIONS: 'false' }, { ACTIONS_ID_TOKEN_REQUEST_URL: REQUEST_URL }])(
    'answers outside-actions without GITHUB_ACTIONS true and without both request variables: %o',
    (env) =>
    {
      expect(findActionsEnvironment(env)).toEqual({ success: true, value: { kind: 'outside-actions' } });
    },
  );

  it.each(['http://pipelines.actions.test/oidc/token', 'not a url'])(
    'answers invalid-request naming the variable for the request URL %s',
    (requestUrl) =>
    {
      const outcome = findActionsEnvironment({
        GITHUB_ACTIONS: 'true',
        ACTIONS_ID_TOKEN_REQUEST_URL: requestUrl,
        ACTIONS_ID_TOKEN_REQUEST_TOKEN: REQUEST_TOKEN,
      });

      expect(outcome).toMatchObject({ success: false, error: { code: 'invalid-request' } });
      expect(outcome.success ? null : outcome.error.message).toContain('ACTIONS_ID_TOKEN_REQUEST_URL');
      expect(JSON.stringify(outcome)).not.toContain(REQUEST_TOKEN);
    },
  );
});

describe('fetchActionsOidcToken', () =>
{
  it('requests the URL with its query and the audience, sends the request token as bearer, and answers the value', async () =>
  {
    const recording = buildRecordingFetch(() => Promise.resolve(Response.json({ value: OIDC_TOKEN })));

    expect(await fetchSpecOidcToken(recording.fetch)).toEqual({ success: true, value: OIDC_TOKEN });

    const expectedUrl = new URL(REQUEST_URL);

    expectedUrl.searchParams.set('audience', AUDIENCE);

    expect(recording.requests).toEqual([
      {
        url: expectedUrl.toString(),
        method: 'GET',
        headers: { authorization: `bearer ${REQUEST_TOKEN}`, accept: 'application/json' },
      },
    ]);
    expect(new URL(recording.requests[0]?.url ?? '').searchParams.get('api-version')).toBe('2.0');
  });

  it.each([
    {
      label: 'a rejected fetch',
      answer: () => Promise.reject(new TypeError('fetch failed')),
      detail: 'did not answer',
    },
    { label: 'status 403', answer: () => Promise.resolve(Response.json({}, { status: 403 })), detail: '403' },
    { label: 'status 500', answer: () => Promise.resolve(Response.json({}, { status: 500 })), detail: '500' },
    {
      label: 'a body without value',
      answer: () => Promise.resolve(Response.json({ count: 1 })),
      detail: 'without an OIDC token',
    },
  ])('answers oidc-token-unavailable for $label, naming only the origin', async (specCase) =>
  {
    const recording = buildRecordingFetch(specCase.answer);
    const outcome = await fetchSpecOidcToken(recording.fetch);

    expect(outcome).toMatchObject({ success: false, error: { code: 'oidc-token-unavailable' } });
    expect(outcome.success ? null : outcome.error.message).toContain('https://pipelines.actions.test');
    expect(outcome.success ? null : outcome.error.message).toContain(specCase.detail);
    expect(JSON.stringify(outcome)).not.toContain(REQUEST_TOKEN);
    expect(JSON.stringify(outcome)).not.toContain('secret_run');
    expect(JSON.stringify(outcome)).not.toContain('api-version');
  });
});
