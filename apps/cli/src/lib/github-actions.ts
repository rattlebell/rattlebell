import type { BellError, BellResult } from '@rattlebell/contract/errors';

export type ActionsOidcRequest = {
  url: URL;
  requestToken: string;
};

type ActionsEnvironmentOutside = {
  kind: 'outside-actions';
};

type ActionsEnvironmentJobWithoutOidc = {
  kind: 'job-without-oidc';
};

type ActionsEnvironmentJobWithOidc = {
  kind: 'job-with-oidc';
  request: ActionsOidcRequest;
};

export type ActionsEnvironment =
  | ActionsEnvironmentOutside
  | ActionsEnvironmentJobWithoutOidc
  | ActionsEnvironmentJobWithOidc;

const REQUEST_URL_VARIABLE = 'ACTIONS_ID_TOKEN_REQUEST_URL';
const REQUEST_TOKEN_VARIABLE = 'ACTIONS_ID_TOKEN_REQUEST_TOKEN';

// GitHub Actions sets the variable in every job, and other CI systems leave it out.
export const isActionsJob = (env: Record<string, string>): boolean =>
{
  return env['GITHUB_ACTIONS'] === 'true';
};

export const findActionsEnvironment = (env: Record<string, string>): BellResult<ActionsEnvironment> =>
{
  const requestUrlText = env[REQUEST_URL_VARIABLE] ?? '';
  const requestToken = env[REQUEST_TOKEN_VARIABLE] ?? '';

  if (requestUrlText !== '' && requestToken !== '')
  {
    const url = URL.parse(requestUrlText);

    // The request token goes to this URL, so it never travels in clear.
    if (url === null || url.protocol !== 'https:')
    {
      return {
        success: false,
        error: {
          code: 'invalid-request',
          message: `${REQUEST_URL_VARIABLE} is not an https URL.`,
          fix:
            `Run \`bell publish\` in a job of GitHub Actions, which sets ${REQUEST_URL_VARIABLE} itself, and leave the variable unset elsewhere.`,
        },
      };
    }

    return { success: true, value: { kind: 'job-with-oidc', request: { url: url, requestToken: requestToken } } };
  }

  if (isActionsJob(env))
  {
    return { success: true, value: { kind: 'job-without-oidc' } };
  }

  return { success: true, value: { kind: 'outside-actions' } };
};

const buildOidcTokenUnavailableError = (params: {
  origin: string;
  answerText: string;
}): BellError =>
{
  return {
    code: 'oidc-token-unavailable',
    message: `GitHub Actions ${params.answerText} at ${params.origin} when bell requested the OIDC token of this job.`,
    fix:
      'Run the job again. If it fails again, set RATTLEBELL_TOKEN from a secret that holds a ci token and run `bell publish` with it.',
  };
};

// GitHub answers { "value": "<jwt>" }, as @actions/core reads it.
const findOidcTokenValue = (body: unknown): string | null =>
{
  if (typeof body !== 'object' || body === null || !('value' in body))
  {
    return null;
  }

  return typeof body.value === 'string' && body.value !== '' ? body.value : null;
};

// A message names only the origin: the query of the URL and the request token stay out of every error.
export const fetchActionsOidcToken = async (params: {
  request: ActionsOidcRequest;
  audience: string;
  fetch: typeof fetch;
}): Promise<BellResult<string>> =>
{
  const url = new URL(params.request.url);

  url.searchParams.set('audience', params.audience);

  const answer = await params.fetch(url.toString(), {
    method: 'GET',
    headers: { authorization: `bearer ${params.request.requestToken}`, accept: 'application/json' },
  }).catch(() => null);

  if (answer === null)
  {
    return {
      success: false,
      error: buildOidcTokenUnavailableError({ origin: url.origin, answerText: 'did not answer' }),
    };
  }

  if (!answer.ok)
  {
    return {
      success: false,
      error: buildOidcTokenUnavailableError({
        origin: url.origin,
        answerText: `answered with status ${answer.status}`,
      }),
    };
  }

  const body: unknown = await answer.json().catch(() => null);
  const oidcToken = findOidcTokenValue(body);

  if (oidcToken === null)
  {
    return {
      success: false,
      error: buildOidcTokenUnavailableError({ origin: url.origin, answerText: 'answered without an OIDC token' }),
    };
  }

  return { success: true, value: oidcToken };
};
