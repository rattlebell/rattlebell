import type { z } from 'zod';

import type { BellError, BellResult } from './errors.ts';
import type { PackageName } from './names.ts';
import type { JsonRouteEntry, NavigationRouteEntry, RouteEntry, RouteGroup } from './routes/entry.ts';
import type { RouteGroups } from './routes/groups.ts';
import type { RattleRevision, TestedToolchainTarget, ToolchainTarget } from './toolchains.ts';
import type { Integrity, Version } from './versions.ts';

import { bellErrorSchema } from './errors.ts';
import {
  buildProofKitArchivePath,
  buildTarballPath,
  buildTestedToolchainArchivePath,
  buildToolchainArchivePath,
} from './registry-layout.ts';
import { API_BASE_PATH } from './routes/entry.ts';
import { routeGroups } from './routes/groups.ts';
import { PRODUCTION_ORIGIN } from './site.ts';

// A json route is a call that answers with its response or a BellError; a navigation route is the URL to navigate to.
type RouteCall<TEntry extends RouteEntry> = TEntry extends JsonRouteEntry
  ? (request: z.input<TEntry['request']>) => Promise<BellResult<z.infer<TEntry['response']>>>
  : TEntry extends NavigationRouteEntry ? (request: z.input<TEntry['request']>) => string
  : never;

type RouteGroupClient<TGroup extends RouteGroup> = {
  [TName in keyof TGroup]: RouteCall<TGroup[TName]>;
};

type RouteGroupClients = {
  [TGroupName in keyof RouteGroups]: RouteGroupClient<RouteGroups[TGroupName]>;
};

export type RegistryClient = RouteGroupClients & {
  // The answer whose body is the tarball, read from the bucket of the registry.
  fetchTarball: (params: { name: PackageName; version: Version; }) => Promise<BellResult<Response>>;
  fetchToolchainArchive: (
    params: { target: ToolchainTarget; rattle: RattleRevision; },
  ) => Promise<BellResult<Response>>;
  fetchTestedToolchainArchive: (
    params: { target: TestedToolchainTarget; rattle: RattleRevision; integrity: Integrity; },
  ) => Promise<BellResult<Response>>;
  fetchProofKitArchive: (
    params: { target: ToolchainTarget; rattle: RattleRevision; proofKitIntegrity: Integrity; },
  ) => Promise<BellResult<Response>>;
};

type RegistryClientParams = {
  // The origin of the registry, such as https://rattlebell.com; empty in a browser on that origin.
  baseUrl: string;
  fetch: typeof fetch;
  // The secret of a cli or ci token; null in a browser, whose cookie carries the session.
  token: string | null;
};

const UPDATE_FIX =
  `Update the CLI as ${PRODUCTION_ORIGIN}/docs/install-the-cli#update shows, and run the command again.`;

const buildUnreachableError = (url: string): BellError =>
{
  return {
    code: 'registry-unreachable',
    message: `The registry did not answer at ${url}.`,
    fix: 'Check the network connection and the registry URL, then run the command again.',
  };
};

const buildUnreadableError = (url: string, status: number): BellError =>
{
  return {
    code: 'internal',
    message: `The registry answered ${status} at ${url} in a form this client does not read.`,
    fix: UPDATE_FIX,
  };
};

// The path of the entry with its parameters filled in, and the fields of the request no parameter took.
const fillRoutePath = (
  entry: RouteEntry,
  request: Record<string, unknown>,
): { path: string; rest: Record<string, unknown>; } =>
{
  const rest = { ...request };

  const path = entry.path.split('/').map((segment) =>
  {
    if (!segment.startsWith(':'))
    {
      return segment;
    }

    const field = segment.slice(1);
    const value = rest[field];

    delete rest[field];

    return encodeURIComponent(String(value));
  }).join('/');

  return { path: `${API_BASE_PATH}${path}`, rest: rest };
};

const buildQueryString = (fields: Record<string, unknown>): string =>
{
  const query = new URLSearchParams();

  for (const [field, value] of Object.entries(fields))
  {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')
    {
      query.set(field, String(value));
    }
  }

  const text = query.toString();

  return text === '' ? '' : `?${text}`;
};

const readAnswer = async (params: {
  url: string;
  answer: Response;
  schema: z.ZodType;
}): Promise<BellResult<unknown>> =>
{
  const body: unknown = await params.answer.json().catch(() => null);

  if (!params.answer.ok)
  {
    const error = bellErrorSchema.safeParse(body);

    return {
      success: false,
      error: error.success ? error.data : buildUnreadableError(params.url, params.answer.status),
    };
  }

  const value = params.schema.safeParse(body);

  if (!value.success)
  {
    return { success: false, error: buildUnreadableError(params.url, params.answer.status) };
  }

  return { success: true, value: value.data };
};

const callJsonRoute = async (params: {
  client: RegistryClientParams;
  entry: JsonRouteEntry;
  request: Record<string, unknown>;
}): Promise<BellResult<unknown>> =>
{
  const filled = fillRoutePath(params.entry, params.request);
  const sendsBody = params.entry.method === 'POST';
  const url = `${params.client.baseUrl}${filled.path}${sendsBody ? '' : buildQueryString(filled.rest)}`;
  const headers: Record<string, string> = { 'accept': 'application/json' };

  if (params.client.token !== null)
  {
    headers['authorization'] = `Bearer ${params.client.token}`;
  }

  const init: RequestInit = { method: params.entry.method, headers: headers };

  if (sendsBody)
  {
    headers['content-type'] = 'application/json';
    init.body = JSON.stringify(filled.rest);
  }

  const answer = await params.client.fetch(url, init).catch(() => null);

  if (answer === null)
  {
    return { success: false, error: buildUnreachableError(url) };
  }

  return readAnswer({ url: url, answer: answer, schema: params.entry.response });
};

const buildRouteGroupClient = <TGroup extends RouteGroup>(
  client: RegistryClientParams,
  group: TGroup,
): RouteGroupClient<TGroup> =>
{
  const calls = Object.entries(group).map(([name, entry]) =>
  {
    if (entry.kind === 'navigation')
    {
      const buildUrl = (request: Record<string, unknown>): string =>
      {
        const filled = fillRoutePath(entry, request);

        return `${client.baseUrl}${filled.path}${buildQueryString(filled.rest)}`;
      };

      return [name, buildUrl];
    }

    const call = (request: Record<string, unknown>): Promise<BellResult<unknown>> =>
    {
      return callJsonRoute({ client: client, entry: entry, request: request });
    };

    return [name, call];
  });

  // Object.fromEntries widens the names and the calls; the mapped type restates what the loop above builds per
  // entry, and readAnswer has parsed each value with the schema of its entry.
  return Object.fromEntries(calls) as RouteGroupClient<TGroup>;
};

const buildRouteGroupClients = (client: RegistryClientParams): RouteGroupClients =>
{
  const groupClients = Object.entries(routeGroups).map(([groupName, group]) =>
  {
    return [groupName, buildRouteGroupClient(client, group)];
  });

  // Object.fromEntries widens the names and the clients; the mapped type restates the client the loop above builds
  // per group of routeGroups.
  return Object.fromEntries(groupClients) as RouteGroupClients;
};

// The answer of a file of the registry; a status other than ok answers the not-found error of the caller.
const fetchRegistryFile = async (params: {
  client: RegistryClientParams;
  path: string;
  buildNotFoundError: (url: string, status: number) => BellError;
}): Promise<BellResult<Response>> =>
{
  const url = `${params.client.baseUrl}${params.path}`;
  const answer = await params.client.fetch(url).catch(() => null);

  if (answer === null)
  {
    return { success: false, error: buildUnreachableError(url) };
  }

  if (!answer.ok)
  {
    return { success: false, error: params.buildNotFoundError(url, answer.status) };
  }

  return { success: true, value: answer };
};

export const createRegistryClient = (params: RegistryClientParams): RegistryClient =>
{
  return {
    ...buildRouteGroupClients(params),
    fetchTarball: async (tarball): Promise<BellResult<Response>> =>
    {
      return fetchRegistryFile({
        client: params,
        path: buildTarballPath(tarball.name, tarball.version),
        buildNotFoundError: (url, status) =>
        {
          return {
            code: 'not-found',
            message: `The registry holds no tarball at ${url} (status ${status}).`,
            fix:
              'The version may have been unpublished. Run `bell install` without the frozen lockfile to resolve again, or pick another version.',
          };
        },
      });
    },
    fetchToolchainArchive: async (toolchain): Promise<BellResult<Response>> =>
    {
      return fetchRegistryFile({
        client: params,
        path: buildToolchainArchivePath(toolchain.target, toolchain.rattle),
        buildNotFoundError: (url, status) =>
        {
          return {
            code: 'toolchain-not-found',
            message: `The registry holds no toolchain archive at ${url} (status ${status}).`,
            fix: 'Run `bell toolchain ls` to see the verified toolchains, then install one of them.',
          };
        },
      });
    },
    fetchTestedToolchainArchive: async (toolchain): Promise<BellResult<Response>> =>
    {
      return fetchRegistryFile({
        client: params,
        path: buildTestedToolchainArchivePath(toolchain),
        buildNotFoundError: (url, status) =>
        {
          return {
            code: 'toolchain-not-found',
            message: `The registry holds no archive of a tested toolchain at ${url} (status ${status}).`,
            fix:
              `If rattlebell.lock names this toolchain, remove its entry testedToolchain, then run \`bell toolchain install --target ${toolchain.target} --no-frozen-lockfile\` to lock one the registry lists.`,
          };
        },
      });
    },
    fetchProofKitArchive: async (proofKit): Promise<BellResult<Response>> =>
    {
      return fetchRegistryFile({
        client: params,
        path: buildProofKitArchivePath(proofKit),
        buildNotFoundError: (url, status) =>
        {
          return {
            code: 'proof-kit-not-found',
            message: `The registry holds no proof kit archive at ${url} (status ${status}).`,
            fix:
              'Run `bell toolchain ls` to see which toolchains have a proof kit, then run `bell toolchain install --proof-kit` again; if the kit is listed and still missing, report this message to the maintainers of rattlebell.',
          };
        },
      });
    },
  };
};

// The items of every page of a route that pages by nextCursor, loaded one after the other; the first failure of a page
// is the answer.
export const loadEveryCursorPage = async <TPage extends { nextCursor: string | null; }, TItem>(params: {
  loadPage: (cursor: string | null) => Promise<BellResult<TPage>>;
  pickItems: (page: TPage) => TItem[];
}): Promise<BellResult<TItem[]>> =>
{
  const items: TItem[] = [];
  let cursor: string | null = null;

  do
  {
    const page = await params.loadPage(cursor);

    if (!page.success)
    {
      return page;
    }

    items.push(...params.pickItems(page.value));
    cursor = page.value.nextCursor;
  }
  while (cursor !== null);

  return { success: true, value: items };
};
