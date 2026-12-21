import type { RegistryObjectLoad } from './platform-check-storage.ts';
import type { RegistryOrigin, RegistryOriginFailure } from './registry-origin.ts';

import { Readable } from 'node:stream';

import { packageNameSchema } from '@rattlebell/contract/names';
import { buildTarballKey, buildTarballPath } from '@rattlebell/contract/registry-layout';
import { versionSchema } from '@rattlebell/contract/versions';
import { describe, expect, it, onTestFinished } from 'vitest';

import { startRegistryOrigin } from './registry-origin.ts';

const REGISTRY_URL = 'https://registry.example.com';
const TARBALL_BYTES = Buffer.from('the bytes of a tarball');

const tarballName = packageNameSchema.parse('acme__parser');
const tarballVersion = versionSchema.parse('1.4.0');

type UpstreamRequest = {
  url: string;
  headers: Record<string, string>;
};

type SpecOrigin = {
  origin: RegistryOrigin;
  loadedKeys: string[];
  upstreamRequests: UpstreamRequest[];
  failures: RegistryOriginFailure[];
};

const fetchUnexpectedly = (): Promise<Response> =>
{
  throw new Error('The spec expected no request to the registry.');
};

// An origin of a stand-in storage and a stand-in registry, closed once the current test finished.
const startSpecOrigin = async (params: {
  answerObject: (key: string) => RegistryObjectLoad;
  answerUpstream?: (url: string) => Promise<Response>;
}): Promise<SpecOrigin> =>
{
  const loadedKeys: string[] = [];
  const upstreamRequests: UpstreamRequest[] = [];
  const failures: RegistryOriginFailure[] = [];
  const answerUpstream = params.answerUpstream ?? fetchUnexpectedly;

  const origin = await startRegistryOrigin({
    loadRegistryObject: (key) =>
    {
      loadedKeys.push(key);

      return Promise.resolve(params.answerObject(key));
    },
    registryUrl: REGISTRY_URL,
    fetch: (input, init) =>
    {
      if (typeof input !== 'string')
      {
        throw new Error('The origin passes each URL as a string.');
      }

      upstreamRequests.push({ url: input, headers: Object.fromEntries(new Headers(init?.headers)) });

      return answerUpstream(input);
    },
    reportFailure: (failure) =>
    {
      failures.push(failure);
    },
  });

  let closed = false;

  onTestFinished(async () =>
  {
    if (!closed)
    {
      await origin.close();
    }
  });

  return {
    origin: {
      url: origin.url,
      close: async () =>
      {
        closed = true;
        await origin.close();
      },
    },
    loadedKeys: loadedKeys,
    upstreamRequests: upstreamRequests,
    failures: failures,
  };
};

const answerNoObject = (): RegistryObjectLoad =>
{
  throw new Error('The spec expected no object to be loaded.');
};

describe('startRegistryOrigin', () =>
{
  it('listens on the loopback address on a port of its own', async () =>
  {
    const spec = await startSpecOrigin({ answerObject: answerNoObject });

    expect(spec.origin.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/u);
  });

  it('streams the object of the key of an archive path', async () =>
  {
    const spec = await startSpecOrigin({
      answerObject: () =>
      {
        return { kind: 'found', body: Readable.from([TARBALL_BYTES]), contentLength: TARBALL_BYTES.length };
      },
    });

    const response = await fetch(`${spec.origin.url}${buildTarballPath(tarballName, tarballVersion)}`);

    expect(response.status).toBe(200);
    expect(response.headers.get('content-length')).toBe(String(TARBALL_BYTES.length));
    expect(Buffer.from(await response.arrayBuffer())).toEqual(TARBALL_BYTES);
    expect(spec.loadedKeys).toEqual([buildTarballKey(tarballName, tarballVersion)]);
  });

  it('answers 404 for an archive the bucket does not hold', async () =>
  {
    const spec = await startSpecOrigin({
      answerObject: () =>
      {
        return { kind: 'not-found' };
      },
    });

    const response = await fetch(`${spec.origin.url}${buildTarballPath(tarballName, tarballVersion)}`);

    expect(response.status).toBe(404);
    expect(spec.failures).toEqual([]);
  });

  it('answers 502 for an archive the bucket failed to answer, and reports it', async () =>
  {
    const spec = await startSpecOrigin({
      answerObject: () =>
      {
        return { kind: 'failed', reason: 'AccessDenied' };
      },
    });

    const response = await fetch(`${spec.origin.url}${buildTarballPath(tarballName, tarballVersion)}`);

    expect(response.status).toBe(502);
    expect(spec.failures).toEqual([
      { kind: 'archive-failed', key: buildTarballKey(tarballName, tarballVersion), reason: 'AccessDenied' },
    ]);
  });

  it('answers 400 for a path that does not decode', async () =>
  {
    const spec = await startSpecOrigin({ answerObject: answerNoObject });

    const response = await fetch(`${spec.origin.url}/registry/tarballs/%E0%A4%A.tgz`);

    expect(response.status).toBe(400);
  });

  it.each([
    '/registry/tarballs/acme__parser/notes.txt',
    '/registry/../api/v2/packages',
    '/',
    '/api/v1',
  ])('answers 404 for the path %s', async (path) =>
  {
    const spec = await startSpecOrigin({ answerObject: answerNoObject });

    const response = await fetch(`${spec.origin.url}${path}`);

    expect(response.status).toBe(404);
  });

  it('forwards a route of the API with its query and its accept header alone, and answers what the registry answered', async () =>
  {
    const spec = await startSpecOrigin({
      answerObject: answerNoObject,
      answerUpstream: () =>
      {
        return Promise.resolve(
          new Response('{"packages":[]}', {
            status: 203,
            headers: { 'content-type': 'application/json', 'set-cookie': 'session=1' },
          }),
        );
      },
    });

    const response = await fetch(`${spec.origin.url}/api/v1/packages?query=parser&cursor=a%2Fb`, {
      headers: { accept: 'application/json', authorization: 'Bearer secret', cookie: 'session=1' },
    });

    expect(response.status).toBe(203);
    expect(response.headers.get('content-type')).toBe('application/json');
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(await response.text()).toBe('{"packages":[]}');
    expect(spec.upstreamRequests).toEqual([
      {
        url: `${REGISTRY_URL}/api/v1/packages?query=parser&cursor=a%2Fb`,
        headers: { accept: 'application/json' },
      },
    ]);
  });

  it('answers 502 for a route the registry did not answer, and reports it', async () =>
  {
    const spec = await startSpecOrigin({
      answerObject: answerNoObject,
      answerUpstream: () =>
      {
        return Promise.reject(new TypeError('fetch failed'));
      },
    });

    const response = await fetch(`${spec.origin.url}/api/v1/packages`);

    expect(response.status).toBe(502);
    expect(spec.failures).toEqual([{ kind: 'upstream-failed', path: '/api/v1/packages', reason: 'TypeError' }]);
  });

  it.each(['POST', 'HEAD', 'DELETE'])('answers 405 for %s', async (method) =>
  {
    const spec = await startSpecOrigin({ answerObject: answerNoObject });

    const response = await fetch(`${spec.origin.url}${buildTarballPath(tarballName, tarballVersion)}`, {
      method: method,
    });

    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('GET');
    expect(spec.loadedKeys).toEqual([]);
  });

  it('refuses connections once closed', async () =>
  {
    const spec = await startSpecOrigin({ answerObject: answerNoObject });

    await spec.origin.close();

    await expect(fetch(`${spec.origin.url}/api/v1/packages`)).rejects.toThrow(TypeError);
  });
});
