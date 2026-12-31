import type { z } from 'zod';

import type { ServedProgram } from './checks.ts';
import type { BellError, BellResult } from './errors.ts';
import type { CompilerArchive, CompilerArchiveKind } from './listed-toolchains.ts';
import type { PackageName } from './names.ts';
import type { JsonRouteEntry, NavigationRouteEntry, RouteEntry, RouteGroup } from './routes/entry.ts';
import type { RouteGroups } from './routes/groups.ts';
import type { ProofKitIdentity, ToolchainIdentity } from './toolchains.ts';
import type { Version } from './versions.ts';

import { formatCompilerText } from './compilers.ts';
import { bellErrorSchema } from './errors.ts';
import { parseJsonText } from './json-text.ts';
import {
  buildCiTarballPath,
  buildCompilerArchivePath,
  buildProofKitArchivePath,
  buildTarballPath,
  buildToolchainArchivePath,
} from './registry-layout.ts';
import { API_BASE_PATH } from './routes/entry.ts';
import { routeGroups } from './routes/groups.ts';
import { UPDATE_FIX } from './site.ts';
import { isSystemError } from './system-call.ts';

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
  // isCi asks at the path by which the registry tells a download of CI.
  fetchTarball: (params: { name: PackageName; version: Version; isCi: boolean; }) => Promise<BellResult<Response>>;
  /** @deprecated Replaced by fetchCompilerArchive. */
  fetchToolchainArchive: (toolchain: ToolchainIdentity) => Promise<BellResult<Response>>;
  /** @deprecated Replaced by fetchCompilerArchive. */
  fetchProofKitArchive: (proofKit: ProofKitIdentity) => Promise<BellResult<Response>>;
  // The answer whose body is the build archive or the proof kit of a compiler, as getToolchainList names it.
  // With an offset, the caller checks whether the server sent the requested range or the whole file.
  fetchCompilerArchive: (archive: CompilerArchive, offsetBytes?: number) => Promise<BellResult<Response>>;
  // The answer whose body is the file of a program of the package. It takes the parsed entry of a package document, so no
  // path that nobody parsed reaches the address; text is what an error calls the file, such as
  // `program serve of acme__http 1.2.0`. createRegistryClient reads no name; a client that leads each call to where the
  // package lives needs it.
  fetchProgram: (params: { name: PackageName; program: ServedProgram; text: string; }) => Promise<BellResult<Response>>;
};

type RegistryClientParams = {
  // The origin of the registry, such as https://rattlebell.com; empty in a browser on that origin.
  baseUrl: string;
  fetch: typeof fetch;
  // The secret of a cli, ci, or read token; null in a browser, whose cookie carries the session.
  token: string | null;
};

// A BellError takes a few hundred bytes; whoever refuses a download may answer a body of any size.
const REFUSAL_BODY_MAX_BYTES = 64 * 1024;
// For the whole body, so neither one that stalls nor one that drips holds the client.
const REFUSAL_BODY_TIMEOUT_MS = 5000;

const buildUnreachableError = (url: string): BellError =>
{
  return {
    code: 'registry-unreachable',
    message: `The registry did not answer at ${url}.`,
    fix: 'Check the network connection and the registry URL, then run the command again.',
  };
};

// Node's fetch keeps a system error as its cause. Only name what the code tells us, since the text of the cause may
// hold parts of the URL that the caller left out of the address.
const describeConnectionFault = (address: string, error: unknown): BellError | null =>
{
  if (!(error instanceof Error) || !isSystemError(error.cause))
  {
    return null;
  }

  switch (error.cause.code)
  {
    case 'CERT_NOT_YET_VALID':
    case 'CERT_HAS_EXPIRED':
      return {
        code: 'registry-unreachable',
        message:
          `The connection to ${address} failed: by the clock of this machine, a certificate on the way is not valid.`,
        fix:
          'Set the clock of this machine to the right time, then run the command again. If the clock is right already, report this message to the maintainers of rattlebell.',
      };
    case 'CERT_UNTRUSTED':
    case 'DEPTH_ZERO_SELF_SIGNED_CERT':
    case 'SELF_SIGNED_CERT_IN_CHAIN':
    case 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY':
    case 'UNABLE_TO_VERIFY_LEAF_SIGNATURE':
      return {
        code: 'registry-unreachable',
        message: `The connection to ${address} failed because a certificate on the way could not be verified.`,
        fix:
          'Check the certificate chain. If your network uses its own certificate authority, set NODE_EXTRA_CA_CERTS to its trusted PEM file before starting bell.',
      };
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return {
        code: 'registry-unreachable',
        message: `The connection to ${address} failed while looking up a host name.`,
        fix: 'Check the registry URL and the DNS settings of your network, then run the command again.',
      };
    case 'ERR_PROXY_INVALID_CONFIG':
      return {
        code: 'registry-unreachable',
        message: `The connection to ${address} could not start because the proxy settings are invalid.`,
        fix: 'Check HTTP_PROXY and HTTPS_PROXY, including their lowercase forms. Use an HTTP or HTTPS proxy URL.',
      };
    case 'ECONNREFUSED':
      return {
        code: 'registry-unreachable',
        message: `The connection to ${address} was refused.`,
        fix: 'Check the host and port in the registry URL and that the service is running, then try again.',
      };
    default:
      return null;
  }
};

// The answer of a server, whatever its status.
export const fetchAnswer = async (params: {
  fetch: typeof fetch;
  url: string;
  init?: RequestInit;
  // The URL as an error may name it, since a query can hold a signature.
  address: string;
  buildUnansweredError: (address: string) => BellError;
}): Promise<BellResult<Response>> =>
{
  try
  {
    return { success: true, value: await params.fetch(params.url, params.init) };
  }
  catch (e)
  {
    return {
      success: false,
      error: describeConnectionFault(params.address, e) ?? params.buildUnansweredError(params.address),
    };
  }
};

// For a refusal without a BellError, such as a gateway's page during an outage. A retry of a write needs care.
const buildRefusedError = (address: string, status: number): BellError =>
{
  if (status === 429)
  {
    return {
      code: 'rate-limited',
      message: `Too many requests reached ${address} (status 429). Try again later.`,
      fix: 'Wait before running the command again.',
    };
  }

  if (status === 408 || status >= 500)
  {
    return {
      code: 'registry-unreachable',
      message: `The registry could not serve the request at ${address} (status ${status}).`,
      fix: 'Try again later. If the command changes the registry, check whether the change took effect first.',
    };
  }

  return {
    code: 'internal',
    message: `The registry refused the request at ${address} (status ${status}).`,
    fix:
      'Check the registry URL and your access to it. If the request keeps failing, report the status to the registry operator.',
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
  // The connection can still break after the headers, while the body arrives.
  const text = await params.answer.text().catch(() => null);

  if (text === null)
  {
    return { success: false, error: buildUnreachableError(params.url) };
  }

  const body = parseJsonText(text);

  if (!params.answer.ok)
  {
    const error = bellErrorSchema.safeParse(body);

    return {
      success: false,
      error: error.success ? error.data : buildRefusedError(params.url, params.answer.status),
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

  const answer = await fetchAnswer({
    fetch: params.client.fetch,
    url: url,
    init: init,
    address: url,
    buildUnansweredError: buildUnreachableError,
  });

  if (!answer.success)
  {
    return answer;
  }

  return readAnswer({ url: url, answer: answer.value, schema: params.entry.response });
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

// Ends the transfer of a body, since an open one nobody reads holds the process until its connection ends. Nobody waits
// for it, and a body that already failed refuses it.
const cancelBody = (body: { cancel: () => Promise<void>; }): void =>
{
  body.cancel().catch(() => null);
};

// The body of a refused download as text; null for one longer than REFUSAL_BODY_MAX_BYTES, and for one that has not
// ended within REFUSAL_BODY_TIMEOUT_MS.
const readRefusalText = async (body: ReadableStream<Uint8Array>): Promise<string | null> =>
{
  const reader = body.getReader();
  const deadline = new AbortController();
  // The cancel ends the read that waits, as if the body had ended.
  const deadlineTimer = setTimeout(() =>
  {
    deadline.abort();
    cancelBody(reader);
  }, REFUSAL_BODY_TIMEOUT_MS);

  try
  {
    const decoder = new TextDecoder();
    let text = '';
    let sizeBytes = 0;
    let read = await reader.read();

    while (!read.done)
    {
      sizeBytes += read.value.byteLength;

      if (sizeBytes > REFUSAL_BODY_MAX_BYTES)
      {
        cancelBody(reader);

        return null;
      }

      text += decoder.decode(read.value, { stream: true });
      read = await reader.read();
    }

    return deadline.signal.aborted ? null : text + decoder.decode();
  }
  finally
  {
    clearTimeout(deadlineTimer);
  }
};

// null for a body of another host than the registry, one that is no JSON by its content type or its text, one past a
// bound of readRefusalText, and one that breaks off.
const readRefusalJson = async (answer: Response): Promise<unknown> =>
{
  if (answer.body === null)
  {
    return null;
  }

  const mediaType = (answer.headers.get('content-type') ?? '').replace(/;.*$/su, '').trim().toLowerCase();

  // The user, or an agent of the user, follows the fix of the registry, so no other host may word one.
  if (answer.redirected || mediaType !== 'application/json')
  {
    cancelBody(answer.body);

    return null;
  }

  try
  {
    const text = await readRefusalText(answer.body);

    return text === null ? null : JSON.parse(text);
  }
  catch
  {
    return null;
  }
};

// A file whose download the registry may send on to another host.
type RedirectedFile = {
  path: string;
  offsetBytes?: number | undefined;
  // What an error calls it, such as `proof kit archive`.
  text: string;
  unavailableCode: 'proof-kit-unavailable' | 'toolchain-unavailable' | 'program-unavailable';
};

// The URL or the path of a file as an output may name it: without its query, which carries a signature where the registry
// sent the download on and where a document names the file of a private package.
export const removeUrlQuery = (url: string): string =>
{
  return url.replace(/[?#].*$/su, '');
};

// An answer that holds no BellError is named by the address that gave it.
const buildFileUnavailableError = (params: {
  file: RedirectedFile;
  address: string;
  answer: Response;
}): BellError =>
{
  // The URL of an answer is empty where no network gave it.
  const address = params.answer.url === '' ? params.address : removeUrlQuery(params.answer.url);

  return {
    code: params.file.unavailableCode,
    message:
      `The ${params.file.text} is not available at the moment: ${address} answered with the status ${params.answer.status}.`,
    fix: 'Run the command again later; if it keeps failing, report this message to the maintainers of rattlebell.',
  };
};

// A failed fetch does not say whether the registry or the host behind its redirect gave no answer.
const buildFileUnreachableError = (file: RedirectedFile, address: string): BellError =>
{
  return {
    code: 'registry-unreachable',
    message:
      `The download of the ${file.text} at ${address} got no answer, from the registry or from the host it may send the download on to.`,
    fix:
      'Check the registry URL and that the network connection reaches both the registry and the host it may send the download on to, such as GitHub for an archive of a compiler, then run the command again.',
  };
};

// The answer whose body is a file, asked for without a token. The caller words the error for no answer and for a status
// other than ok, by the address of the file without its query.
export const fetchServedFile = async (params: {
  fetch: typeof fetch;
  url: string;
  offsetBytes?: number | undefined;
  buildUnansweredError: (address: string) => BellError;
  readRefusedError: (address: string, answer: Response) => BellError | Promise<BellError>;
}): Promise<BellResult<Response>> =>
{
  const address = removeUrlQuery(params.url);
  const answer = await fetchAnswer({
    fetch: params.fetch,
    url: params.url,
    address: address,
    ...(params.offsetBytes === undefined ? {} : { init: { headers: { range: `bytes=${params.offsetBytes}-` } } }),
    buildUnansweredError: params.buildUnansweredError,
  });

  if (!answer.success)
  {
    return answer;
  }

  if (!answer.value.ok)
  {
    const error = await params.readRefusedError(address, answer.value);

    if (answer.value.body !== null)
    {
      cancelBody(answer.value.body);
    }

    return { success: false, error: error };
  }

  return answer;
};

const fetchRedirectedFile = (
  client: RegistryClientParams,
  file: RedirectedFile,
): Promise<BellResult<Response>> =>
{
  return fetchServedFile({
    fetch: client.fetch,
    url: `${client.baseUrl}${file.path}`,
    offsetBytes: file.offsetBytes,
    buildUnansweredError: (address) =>
    {
      return buildFileUnreachableError(file, address);
    },
    readRefusedError: async (address, answer) =>
    {
      const error = bellErrorSchema.safeParse(await readRefusalJson(answer));

      return error.success ? error.data : buildFileUnavailableError({ file: file, address: address, answer: answer });
    },
  });
};

const compilerArchiveKindTexts: Record<CompilerArchiveKind, string> = {
  'build': 'build archive',
  'proof-kit': 'proof kit archive',
};

// Only an absent file warrants choosing another version. A registry can give a more specific reason in its own words.
const readArchiveRefusal = async (address: string, answer: Response, missing: BellError): Promise<BellError> =>
{
  const error = bellErrorSchema.safeParse(await readRefusalJson(answer));

  if (error.success)
  {
    return error.data;
  }

  return answer.status === 404 || answer.status === 410 ? missing : buildRefusedError(address, answer.status);
};

export const createRegistryClient = (params: RegistryClientParams): RegistryClient =>
{
  return {
    ...buildRouteGroupClients(params),
    fetchTarball: async (tarball): Promise<BellResult<Response>> =>
    {
      const path = tarball.isCi
        ? buildCiTarballPath(tarball.name, tarball.version)
        : buildTarballPath(tarball.name, tarball.version);

      return fetchServedFile({
        fetch: params.fetch,
        url: `${params.baseUrl}${path}`,
        buildUnansweredError: buildUnreachableError,
        readRefusedError: (address, answer) =>
        {
          return readArchiveRefusal(address, answer, {
            code: 'not-found',
            message: `The registry holds no tarball at ${address} (status ${answer.status}).`,
            fix:
              'The version may have been unpublished. Run `bell install` without the frozen lockfile to resolve again, or pick another version.',
          });
        },
      });
    },
    fetchToolchainArchive: async (toolchain): Promise<BellResult<Response>> =>
    {
      return fetchServedFile({
        fetch: params.fetch,
        url: `${params.baseUrl}${buildToolchainArchivePath(toolchain.target, toolchain.rattle)}`,
        buildUnansweredError: buildUnreachableError,
        readRefusedError: (address, answer) =>
        {
          return readArchiveRefusal(address, answer, {
            code: 'toolchain-not-found',
            message: `The registry holds no toolchain archive at ${address} (status ${answer.status}).`,
            fix: 'Run `bell toolchain ls` to see the verified toolchains, then install one of them.',
          });
        },
      });
    },
    fetchProofKitArchive: async (proofKit): Promise<BellResult<Response>> =>
    {
      return fetchRedirectedFile(params, {
        path: buildProofKitArchivePath(proofKit),
        text: 'proof kit archive',
        unavailableCode: 'proof-kit-unavailable',
      });
    },
    fetchCompilerArchive: async (archive, offsetBytes): Promise<BellResult<Response>> =>
    {
      return fetchRedirectedFile(params, {
        path: buildCompilerArchivePath(archive),
        offsetBytes: offsetBytes,
        text: `${compilerArchiveKindTexts[archive.kind]} of ${formatCompilerText(archive.compiler)}`,
        unavailableCode: 'toolchain-unavailable',
      });
    },
    fetchProgram: async (file): Promise<BellResult<Response>> =>
    {
      return fetchRedirectedFile(params, {
        path: file.program.path,
        text: file.text,
        unavailableCode: 'program-unavailable',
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
