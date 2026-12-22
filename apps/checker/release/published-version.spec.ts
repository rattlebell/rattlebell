import type { PublishedVersionLookup } from './published-version.ts';

import { describe, expect, it } from 'vitest';

import { findPublishedVersion } from './published-version.ts';

const IMAGE = 'ghcr.io/rattlebell/checker';
const VERSION = '0.1.3';
const USERNAME = 'release-actor';
const PASSWORD = 'password-of-the-spec';
const REGISTRY_TOKEN = 'registry-token-of-the-spec';
const TOKEN_URL = 'https://ghcr.io/token?service=ghcr.io&scope=repository%3Arattlebell%2Fchecker%3Apull';
const TAG_LIST_URL = 'https://ghcr.io/v2/rattlebell/checker/tags/list';
const NEXT_PAGE_URL = 'https://ghcr.io/v2/rattlebell/checker/tags/list?last=0.1.0&n=1';

type RegistryRequest = {
  url: string;
  authorization: string | null;
};

type StandInRegistry = {
  fetch: typeof fetch;
  requests: RegistryRequest[];
};

// A stand-in of ghcr.io that answers each URL the spec names with the answer ghcr.io gave such a request, and fails the
// spec for any other URL. Each answer is built anew, since a body reads once.
const buildStandInRegistry = (answers: Record<string, () => Promise<Response>>): StandInRegistry =>
{
  const requests: RegistryRequest[] = [];

  return {
    fetch: (input, init) =>
    {
      if (typeof input !== 'string')
      {
        throw new Error('The lookup passes each URL as a string.');
      }

      requests.push({ url: input, authorization: new Headers(init?.headers).get('authorization') });

      const answer = answers[input];

      if (answer === undefined)
      {
        throw new Error(`The spec expected no request to ${input}.`);
      }

      return answer();
    },
    requests: requests,
  };
};

const grantPullToken = (): Promise<Response> =>
{
  return Promise.resolve(Response.json({ token: REGISTRY_TOKEN }));
};

const listTags = (tags: string[] | null, link: string | null = null): () => Promise<Response> =>
{
  const headers: Record<string, string> = {};

  if (link !== null)
  {
    headers['link'] = link;
  }

  return () => Promise.resolve(Response.json({ name: 'rattlebell/checker', tags: tags }, { headers: headers }));
};

const refuse = (status: number, body: string): () => Promise<Response> =>
{
  return () => Promise.resolve(new Response(body, { status: status }));
};

const findSpecVersion = (registry: StandInRegistry): Promise<PublishedVersionLookup> =>
{
  return findPublishedVersion({
    image: IMAGE,
    version: VERSION,
    username: USERNAME,
    password: PASSWORD,
    fetch: registry.fetch,
  });
};

const expectUnclearWithoutCredential = (lookup: PublishedVersionLookup, answer: string): void =>
{
  expect(lookup).toEqual({ kind: 'unclear', answer: answer });
  expect(JSON.stringify(lookup)).not.toContain(PASSWORD);
  expect(JSON.stringify(lookup)).not.toContain(REGISTRY_TOKEN);
};

describe('findPublishedVersion', () =>
{
  it('is published for a version the tag list holds, asked with the pull token the credentials were granted', async () =>
  {
    const registry = buildStandInRegistry({
      [TOKEN_URL]: grantPullToken,
      [TAG_LIST_URL]: listTags(['0.1.0', VERSION]),
    });

    expect(await findSpecVersion(registry)).toEqual({ kind: 'published' });
    expect(registry.requests).toEqual([
      { url: TOKEN_URL, authorization: `Basic ${Buffer.from(`${USERNAME}:${PASSWORD}`).toString('base64')}` },
      { url: TAG_LIST_URL, authorization: `Bearer ${REGISTRY_TOKEN}` },
    ]);
  });

  it('is published for a version on a later page of the tag list', async () =>
  {
    const registry = buildStandInRegistry({
      [TOKEN_URL]: grantPullToken,
      [TAG_LIST_URL]: listTags(['0.1.0'], '</v2/rattlebell/checker/tags/list?last=0.1.0&n=1>; rel="next"'),
      [NEXT_PAGE_URL]: listTags([VERSION]),
    });

    expect(await findSpecVersion(registry)).toEqual({ kind: 'published' });
    expect(registry.requests.at(-1)).toEqual({ url: NEXT_PAGE_URL, authorization: `Bearer ${REGISTRY_TOKEN}` });
  });

  it('is unpublished once the last page of the tag list passed without the version', async () =>
  {
    const registry = buildStandInRegistry({
      [TOKEN_URL]: grantPullToken,
      [TAG_LIST_URL]: listTags(['0.1.0'], '</v2/rattlebell/checker/tags/list?last=0.1.0&n=1>; rel="next"'),
      [NEXT_PAGE_URL]: listTags(['0.1.1', '0.1.2']),
    });

    expect(await findSpecVersion(registry)).toEqual({ kind: 'unpublished' });
  });

  it('is unpublished for a repository that lists its tags as null', async () =>
  {
    const registry = buildStandInRegistry({ [TOKEN_URL]: grantPullToken, [TAG_LIST_URL]: listTags(null) });

    expect(await findSpecVersion(registry)).toEqual({ kind: 'unpublished' });
  });

  it('is unpublished for a repository the registry answers NAME_UNKNOWN for', async () =>
  {
    const registry = buildStandInRegistry({
      [TOKEN_URL]: grantPullToken,
      [TAG_LIST_URL]: refuse(
        404,
        '{"errors":[{"code":"NAME_UNKNOWN","message":"repository name not known to registry"}]}',
      ),
    });

    expect(await findSpecVersion(registry)).toEqual({ kind: 'unpublished' });
  });

  it('is unclear for the denial ghcr.io gives an anonymous token request for a missing package', async () =>
  {
    const denial = '{"errors":[{"code":"DENIED","message":"requested access to the resource is denied"}]}';
    const registry = buildStandInRegistry({ [TOKEN_URL]: refuse(403, denial) });

    expectUnclearWithoutCredential(await findSpecVersion(registry), `the token request answered HTTP 403: ${denial}`);
    expect(registry.requests.map((request) => request.url)).toEqual([TOKEN_URL]);
  });

  it('is unclear, without the body, for a token answer that names no token', async () =>
  {
    const registry = buildStandInRegistry({
      [TOKEN_URL]: () => Promise.resolve(Response.json({ access_token: REGISTRY_TOKEN })),
    });

    expectUnclearWithoutCredential(
      await findSpecVersion(registry),
      'the token request answered HTTP 200 without a token',
    );
  });

  it.each([
    { status: 401, body: '{"errors":[{"code":"UNAUTHORIZED","message":"authentication required"}]}' },
    { status: 403, body: '{"errors":[{"code":"DENIED","message":"invalid token"}]}' },
    { status: 404, body: '{"errors":[{"code":"MANIFEST_UNKNOWN","message":"manifest unknown"}]}' },
    { status: 429, body: '{"errors":[{"code":"TOOMANYREQUESTS","message":"rate limited"}]}' },
    { status: 200, body: '{"name":"rattlebell/checker"}' },
  ])('is unclear for a tag list that answers HTTP $status with $body', async (answer) =>
  {
    const registry = buildStandInRegistry({
      [TOKEN_URL]: grantPullToken,
      [TAG_LIST_URL]: refuse(answer.status, answer.body),
    });

    expectUnclearWithoutCredential(
      await findSpecVersion(registry),
      `the tag list answered HTTP ${answer.status}: ${answer.body}`,
    );
  });

  it('is unclear for an outage page, shown on one line and cut to 500 characters', async () =>
  {
    const page = `<html>\n<body>\n${'Unicorn! '.repeat(100)}\n</body>\n</html>`;
    const registry = buildStandInRegistry({ [TOKEN_URL]: grantPullToken, [TAG_LIST_URL]: refuse(503, page) });

    // The 14 characters of "<html> <body> " and 54 times the 9 of "Unicorn! " fill the 500.
    expectUnclearWithoutCredential(
      await findSpecVersion(registry),
      `the tag list answered HTTP 503: <html> <body> ${'Unicorn! '.repeat(54)}`,
    );
  });

  it('is unclear for a request that gets no answer, named by the system code of its cause', async () =>
  {
    const registry = buildStandInRegistry({
      [TOKEN_URL]: () =>
      {
        const cause = Object.assign(new Error('getaddrinfo ENOTFOUND ghcr.io'), { code: 'ENOTFOUND' });

        return Promise.reject(new TypeError('fetch failed', { cause: cause }));
      },
    });

    expectUnclearWithoutCredential(
      await findSpecVersion(registry),
      'the token request got no answer: TypeError (ENOTFOUND)',
    );
  });

  it('is unclear, and asks nothing there, for a next page outside ghcr.io', async () =>
  {
    const link = '<https://registry.example.com/v2/rattlebell/checker/tags/list?last=0.1.0>; rel="next"';
    const registry = buildStandInRegistry({ [TOKEN_URL]: grantPullToken, [TAG_LIST_URL]: listTags(['0.1.0'], link) });

    expectUnclearWithoutCredential(
      await findSpecVersion(registry),
      `the tag list links a next page outside https://ghcr.io: ${link}`,
    );
    expect(registry.requests.map((request) => request.url)).toEqual([TOKEN_URL, TAG_LIST_URL]);
  });

  it('throws for an image outside ghcr.io', async () =>
  {
    const registry = buildStandInRegistry({});

    await expect(findPublishedVersion({
      image: 'docker.io/rattlebell/checker',
      version: VERSION,
      username: USERNAME,
      password: PASSWORD,
      fetch: registry.fetch,
    })).rejects.toThrow('The lookup asks ghcr.io alone, and docker.io/rattlebell/checker lies elsewhere.');
    expect(registry.requests).toEqual([]);
  });
});
