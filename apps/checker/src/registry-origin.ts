import type { IncomingMessage, ServerResponse } from 'node:http';

import type { RegistryObjectLoad } from './platform-check-storage.ts';

import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { parseRegistryArchivePath } from '@rattlebell/contract/registry-layout';
import { API_BASE_PATH } from '@rattlebell/contract/routes/entry';

import { formatErrorCause } from './error-cause.ts';

const LOOPBACK_HOST = '127.0.0.1';

type RegistryOriginFailureArchive = {
  kind: 'archive-failed';
  key: string;
  reason: string;
};

type RegistryOriginFailureUpstream = {
  kind: 'upstream-failed';
  path: string;
  reason: string;
};

// What the origin answered 502 for, or a body it could not finish; the caller logs it.
export type RegistryOriginFailure = RegistryOriginFailureArchive | RegistryOriginFailureUpstream;

export type RegistryOrigin = {
  // Such as http://127.0.0.1:41234, with no slash at the end.
  url: string;
  // Settles once the server closed; it ends every connection still open.
  close: () => Promise<void>;
};

type RegistryOriginParams = {
  loadRegistryObject: (key: string) => Promise<RegistryObjectLoad>;
  // The https origin of the registry, which answers every route below API_BASE_PATH.
  registryUrl: string;
  fetch: typeof fetch;
  reportFailure: (failure: RegistryOriginFailure) => void;
};

const answerStatus = (response: ServerResponse, status: number, headers: Record<string, string> = {}): void =>
{
  response.writeHead(status, headers).end();
};

// A body that breaks off ends the connection, so the client reads a short body and its integrity check refuses it.
const streamBody = async (body: Readable, response: ServerResponse): Promise<string | null> =>
{
  try
  {
    await pipeline(body, response);

    return null;
  }
  catch (e)
  {
    response.destroy();

    return formatErrorCause(e);
  }
};

const answerArchive = async (params: {
  origin: RegistryOriginParams;
  key: string;
  response: ServerResponse;
}): Promise<void> =>
{
  const object = await params.origin.loadRegistryObject(params.key);

  switch (object.kind)
  {
    case 'not-found':
      answerStatus(params.response, 404);

      return;
    case 'failed':
      params.origin.reportFailure({ kind: 'archive-failed', key: params.key, reason: object.reason });
      answerStatus(params.response, 502);

      return;
    case 'found':
    {
      params.response.statusCode = 200;
      params.response.setHeader('content-type', 'application/octet-stream');

      if (object.contentLength !== null)
      {
        params.response.setHeader('content-length', object.contentLength);
      }

      const streamFault = await streamBody(object.body, params.response);

      if (streamFault !== null)
      {
        params.origin.reportFailure({ kind: 'archive-failed', key: params.key, reason: streamFault });
      }

      return;
    }
  }
};

// null for a fetch that rejected, which it reports.
const fetchFromRegistry = async (params: {
  origin: RegistryOriginParams;
  pathWithQuery: string;
  headers: Record<string, string>;
}): Promise<Response | null> =>
{
  try
  {
    return await params.origin.fetch(`${params.origin.registryUrl}${params.pathWithQuery}`, {
      headers: params.headers,
    });
  }
  catch (e)
  {
    params.origin.reportFailure({ kind: 'upstream-failed', path: params.pathWithQuery, reason: formatErrorCause(e) });

    return null;
  }
};

// Forwards the accept header alone, so nothing of the client but what it asks for reaches the registry.
const answerFromRegistry = async (params: {
  origin: RegistryOriginParams;
  pathWithQuery: string;
  accept: string | null;
  response: ServerResponse;
}): Promise<void> =>
{
  const headers: Record<string, string> = {};

  if (params.accept !== null)
  {
    headers['accept'] = params.accept;
  }

  const upstream = await fetchFromRegistry({
    origin: params.origin,
    pathWithQuery: params.pathWithQuery,
    headers: headers,
  });

  if (upstream === null)
  {
    answerStatus(params.response, 502);

    return;
  }

  params.response.statusCode = upstream.status;

  const contentType = upstream.headers.get('content-type');

  if (contentType !== null)
  {
    params.response.setHeader('content-type', contentType);
  }

  if (upstream.body === null)
  {
    params.response.end();

    return;
  }

  const streamFault = await streamBody(Readable.fromWeb(upstream.body), params.response);

  if (streamFault !== null)
  {
    params.origin.reportFailure({ kind: 'upstream-failed', path: params.pathWithQuery, reason: streamFault });
  }
};

const decodePath = (path: string): string | null =>
{
  try
  {
    return decodeURIComponent(path);
  }
  catch
  {
    return null;
  }
};

const answerOriginRequest = async (params: {
  origin: RegistryOriginParams;
  request: IncomingMessage;
  response: ServerResponse;
}): Promise<void> =>
{
  if (params.request.method !== 'GET')
  {
    answerStatus(params.response, 405, { allow: 'GET' });

    return;
  }

  // Only the path and the query count: the parse resolves dot segments, and a host in the request target is dropped.
  const url = new URL(params.request.url ?? '/', `http://${LOOPBACK_HOST}`);

  if (url.pathname.startsWith(`${API_BASE_PATH}/`))
  {
    await answerFromRegistry({
      origin: params.origin,
      pathWithQuery: `${url.pathname}${url.search}`,
      accept: params.request.headers.accept ?? null,
      response: params.response,
    });

    return;
  }

  const decodedPath = decodePath(url.pathname);

  if (decodedPath === null)
  {
    answerStatus(params.response, 400);

    return;
  }

  const key = parseRegistryArchivePath(decodedPath);

  if (key === null)
  {
    answerStatus(params.response, 404);

    return;
  }

  await answerArchive({ origin: params.origin, key: key, response: params.response });
};

// The registry for bell on this machine during the installs: an archive path of the client answers the object of its
// key in the registry bucket, a route below API_BASE_PATH answers from the registry, and nothing else answers.
export const startRegistryOrigin = async (params: RegistryOriginParams): Promise<RegistryOrigin> =>
{
  const server = createServer((request, response) =>
  {
    void answerOriginRequest({ origin: params, request: request, response: response });
  });

  await new Promise<void>((resolve, reject) =>
  {
    server.once('error', reject);
    server.listen(0, LOOPBACK_HOST, () =>
    {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const address = server.address();

  if (address === null || typeof address === 'string')
  {
    throw new Error('A server that listens on TCP has an address with a port.');
  }

  return {
    url: `http://${LOOPBACK_HOST}:${address.port}`,
    close: () =>
    {
      return new Promise((resolve, reject) =>
      {
        server.close((error) =>
        {
          if (error !== undefined)
          {
            reject(error);

            return;
          }

          resolve();
        });
        server.closeAllConnections();
      });
    },
  };
};
