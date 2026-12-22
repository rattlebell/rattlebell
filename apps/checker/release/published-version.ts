import { z } from 'zod';

import { formatErrorCause } from '../src/error-cause.ts';

const GHCR_ORIGIN = 'https://ghcr.io';
const GHCR_IMAGE_PREFIX = 'ghcr.io/';
// A refusal of the registry is a short JSON error; the cut keeps an HTML page of an outage readable in the log.
const ANSWER_EXCERPT_MAX_LENGTH = 500;

const pullTokenSchema = z.object({ token: z.string().min(1) });
// The distribution spec lets a repository without a tag list its tags as null.
const tagListPageSchema = z.object({ tags: z.array(z.string()).nullable() });
const registryErrorsSchema = z.object({ errors: z.array(z.object({ code: z.string() })) });

type PublishedVersionLookupPublished = {
  kind: 'published';
};

type PublishedVersionLookupUnpublished = {
  kind: 'unpublished';
};

type PublishedVersionLookupUnclear = {
  kind: 'unclear';
  // What the registry answered, or why no answer came; never a credential.
  answer: string;
};

export type PublishedVersionLookup =
  | PublishedVersionLookupPublished
  | PublishedVersionLookupUnpublished
  | PublishedVersionLookupUnclear;

type RegistryAnswerReceived = {
  isReceived: true;
  status: number;
  body: string;
  link: string | null;
};

type RegistryAnswerMissing = {
  isReceived: false;
  reason: string;
};

type RegistryAnswer = RegistryAnswerReceived | RegistryAnswerMissing;

type PullTokenGranted = {
  kind: 'granted';
  token: string;
};

type PullToken = PullTokenGranted | PublishedVersionLookupUnclear;

// A fetch that rejects carries its system code, such as ENOTFOUND, on its cause.
const formatRequestFailure = (error: unknown): string =>
{
  if (error instanceof Error && error.cause !== undefined)
  {
    return `${formatErrorCause(error)} (${formatErrorCause(error.cause)})`;
  }

  return formatErrorCause(error);
};

const requestRegistry = async (params: {
  fetch: typeof fetch;
  url: string;
  authorization: string;
}): Promise<RegistryAnswer> =>
{
  try
  {
    const response = await params.fetch(params.url, { headers: { authorization: params.authorization } });

    return {
      isReceived: true,
      status: response.status,
      body: await response.text(),
      link: response.headers.get('link'),
    };
  }
  catch (e)
  {
    return { isReceived: false, reason: formatRequestFailure(e) };
  }
};

const parseJsonBody = (body: string): unknown =>
{
  try
  {
    return JSON.parse(body);
  }
  catch
  {
    return null;
  }
};

// One line, so a body of the registry can neither break the ::error:: line it is shown in nor start a command of its own.
const formatAnswerExcerpt = (text: string): string =>
{
  return text.replace(/\s+/gu, ' ').trim().slice(0, ANSWER_EXCERPT_MAX_LENGTH);
};

const buildUnclearLookup = (request: string, answer: RegistryAnswer): PublishedVersionLookupUnclear =>
{
  if (!answer.isReceived)
  {
    return { kind: 'unclear', answer: `the ${request} got no answer: ${answer.reason}` };
  }

  return {
    kind: 'unclear',
    answer: `the ${request} answered HTTP ${answer.status}: ${formatAnswerExcerpt(answer.body)}`,
  };
};

const fetchPullToken = async (params: {
  fetch: typeof fetch;
  repository: string;
  username: string;
  password: string;
}): Promise<PullToken> =>
{
  const query = new URLSearchParams({ service: 'ghcr.io', scope: `repository:${params.repository}:pull` });
  const credentials = Buffer.from(`${params.username}:${params.password}`).toString('base64');
  const answer = await requestRegistry({
    fetch: params.fetch,
    url: `${GHCR_ORIGIN}/token?${query.toString()}`,
    authorization: `Basic ${credentials}`,
  });

  if (!answer.isReceived || answer.status !== 200)
  {
    return buildUnclearLookup('token request', answer);
  }

  const grant = pullTokenSchema.safeParse(parseJsonBody(answer.body));

  // The body of a granted request may hold a credential under another name, so it stays out of the answer.
  if (!grant.success)
  {
    return { kind: 'unclear', answer: 'the token request answered HTTP 200 without a token' };
  }

  return { kind: 'granted', token: grant.data.token };
};

// The URL of the next page from a header such as </v2/rattlebell/checker/tags/list?last=0.1.0&n=1>; rel="next", or null
// for one that names no next page on ghcr.io, which would carry the pull token elsewhere.
const findNextPageUrl = (link: string): string | null =>
{
  const target = /^<([^>]+)>;\s*rel="next"$/u.exec(link.trim())?.[1];

  if (target === undefined)
  {
    return null;
  }

  const url = new URL(target, GHCR_ORIGIN);

  return url.origin === GHCR_ORIGIN ? url.href : null;
};

const hasRegistryErrorCode = (body: string, code: string): boolean =>
{
  const errors = registryErrorsSchema.safeParse(parseJsonBody(body));

  return errors.success && errors.data.errors.some((error) => error.code === code);
};

const findVersionFromTagListPage = async (params: {
  fetch: typeof fetch;
  pageUrl: string;
  token: string;
  version: string;
}): Promise<PublishedVersionLookup> =>
{
  const answer = await requestRegistry({
    fetch: params.fetch,
    url: params.pageUrl,
    authorization: `Bearer ${params.token}`,
  });

  if (!answer.isReceived)
  {
    return buildUnclearLookup('tag list', answer);
  }

  // The distribution spec answers NAME_UNKNOWN for a repository the registry does not know, so no version of it exists.
  if (answer.status === 404 && hasRegistryErrorCode(answer.body, 'NAME_UNKNOWN'))
  {
    return { kind: 'unpublished' };
  }

  const page = tagListPageSchema.safeParse(parseJsonBody(answer.body));

  if (answer.status !== 200 || !page.success)
  {
    return buildUnclearLookup('tag list', answer);
  }

  if (page.data.tags?.includes(params.version) === true)
  {
    return { kind: 'published' };
  }

  if (answer.link === null)
  {
    return { kind: 'unpublished' };
  }

  const nextPageUrl = findNextPageUrl(answer.link);

  if (nextPageUrl === null)
  {
    return {
      kind: 'unclear',
      answer: `the tag list links a next page outside ${GHCR_ORIGIN}: ${formatAnswerExcerpt(answer.link)}`,
    };
  }

  return findVersionFromTagListPage({
    fetch: params.fetch,
    pageUrl: nextPageUrl,
    token: params.token,
    version: params.version,
  });
};

// Asks ghcr.io whether the version is a tag of the image: published or unpublished only on an answer of the registry
// that says so, unclear for every other answer, such as a denial, which reads the same for a missing package.
export const findPublishedVersion = async (params: {
  image: string;
  version: string;
  username: string;
  password: string;
  fetch: typeof fetch;
}): Promise<PublishedVersionLookup> =>
{
  if (!params.image.startsWith(GHCR_IMAGE_PREFIX))
  {
    throw new Error(`The lookup asks ghcr.io alone, and ${params.image} lies elsewhere.`);
  }

  const repository = params.image.slice(GHCR_IMAGE_PREFIX.length);
  const pullToken = await fetchPullToken({
    fetch: params.fetch,
    repository: repository,
    username: params.username,
    password: params.password,
  });

  if (pullToken.kind === 'unclear')
  {
    return pullToken;
  }

  return findVersionFromTagListPage({
    fetch: params.fetch,
    pageUrl: `${GHCR_ORIGIN}/v2/${repository}/tags/list`,
    token: pullToken.token,
    version: params.version,
  });
};
