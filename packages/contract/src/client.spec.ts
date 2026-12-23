import { describe, expect, it } from 'vitest';

import type { BellError, BellResult } from './errors.ts';
import type { PackageName } from './names.ts';

import { createRegistryClient, loadEveryCursorPage } from './client.ts';
import { parsePackageName } from './names.ts';
import { routeGroups } from './routes/groups.ts';
import { rattleRevisionSchema, testedToolchainTargetSchema, toolchainTargetSchema } from './toolchains.ts';
import { integritySchema, versionSchema } from './versions.ts';

type SeenRequest = {
  url: string;
  init: RequestInit;
};

// A fetch that records each request and answers with the next answer of the list; null stands for a failed request.
const createRecordingFetch = (answers: (Response | null)[]): { fetch: typeof fetch; seen: SeenRequest[]; } =>
{
  const seen: SeenRequest[] = [];
  const queue = [...answers];

  const recordingFetch = (input: string | URL | Request, init?: RequestInit): Promise<Response> =>
  {
    seen.push({ url: input instanceof Request ? input.url : String(input), init: init ?? {} });

    const answer = queue.shift() ?? null;

    return answer === null ? Promise.reject(new Error('network down')) : Promise.resolve(answer);
  };

  return { fetch: recordingFetch, seen: seen };
};

const parseNameOrThrow = (text: string): PackageName =>
{
  const parsed = parsePackageName(text);

  if (!parsed.success)
  {
    throw new Error(`not a package name: ${text}`);
  }

  return parsed.value;
};

describe('createRegistryClient', () =>
{
  it('fills the path, sends the other fields of a GET as its query, and the token as a bearer', async () =>
  {
    const recording = createRecordingFetch([Response.json({ packages: [], nextCursor: null })]);
    const client = createRegistryClient({ baseUrl: 'https://r.test', fetch: recording.fetch, token: 'bell_cli_x' });

    const answer = await client.packages.listPackages({ query: 'ser', cursor: null });

    expect(answer).toEqual({ success: true, value: { packages: [], nextCursor: null } });
    expect(recording.seen[0]?.url).toBe('https://r.test/api/v1/packages?query=ser');
    expect(recording.seen[0]?.init.headers).toMatchObject({ authorization: 'Bearer bell_cli_x' });
  });

  it('sends the fields of a POST that no path parameter took as its JSON body, and no bearer without a token', async () =>
  {
    const recording = createRecordingFetch([Response.json({ approved: true })]);
    const client = createRegistryClient({ baseUrl: '', fetch: recording.fetch, token: null });

    await client.tokens.approveDeviceLogin({ userCode: 'ABCD-1234' });

    expect(recording.seen[0]?.url).toBe('/api/v1/device/ABCD-1234/approve');
    expect(recording.seen[0]?.init.method).toBe('POST');
    expect(recording.seen[0]?.init.body).toBe('{}');
    expect(recording.seen[0]?.init.headers).not.toHaveProperty('authorization');
  });

  it('answers with the BellError of the registry', async () =>
  {
    const error = { code: 'name-taken', message: 'The name is taken.', fix: 'Pick another name.' };
    const recording = createRecordingFetch([Response.json(error, { status: 409 })]);
    const client = createRegistryClient({ baseUrl: 'https://r.test', fetch: recording.fetch, token: null });

    expect(await client.system.getHealth({})).toEqual({ success: false, error: error });
  });

  it('answers registry-unreachable when the request fails, and internal for a body it does not read', async () =>
  {
    const recording = createRecordingFetch([null, Response.json({ ok: 'yes' }), new Response('oops', { status: 502 })]);
    const client = createRegistryClient({ baseUrl: 'https://r.test', fetch: recording.fetch, token: null });

    const unreachable = await client.system.getHealth({});
    const unreadable = await client.system.getHealth({});
    const gateway = await client.system.getHealth({});

    expect(unreachable.success ? '' : unreachable.error.code).toBe('registry-unreachable');
    expect(unreadable.success ? '' : unreadable.error.code).toBe('internal');
    expect(gateway.success ? '' : gateway.error.code).toBe('internal');
  });

  it('holds a client for every route group of the table, the downloads among them', async () =>
  {
    const downloads = {
      weeklyDownloads: 3,
      weeklyVersionDownloads: { '1.2.3': 3 },
      dailyDownloads: [{ day: '2026-12-19', downloads: 3 }],
    };
    const recording = createRecordingFetch([Response.json(downloads)]);
    const client = createRegistryClient({ baseUrl: 'https://r.test', fetch: recording.fetch, token: null });

    expect(Object.keys(client).toSorted()).toEqual(
      [
        ...Object.keys(routeGroups),
        'fetchTarball',
        'fetchToolchainArchive',
        'fetchTestedToolchainArchive',
        'fetchProofKitArchive',
      ].toSorted(),
    );
    expect(await client.downloads.getPackageDownloads({ name: parseNameOrThrow('acme__file_path') })).toEqual({
      success: true,
      value: downloads,
    });
    expect(recording.seen[0]?.url).toBe('https://r.test/api/v1/packages/acme__file_path/downloads');
  });

  it('builds the URL of a navigation route and sends nothing', () =>
  {
    const recording = createRecordingFetch([]);
    const client = createRegistryClient({ baseUrl: 'https://r.test', fetch: recording.fetch, token: null });

    expect(client.auth.startGithubLogin({ returnTo: '/account' })).toBe(
      'https://r.test/api/v1/auth/github/start?returnTo=%2Faccount',
    );
    expect(recording.seen).toEqual([]);
  });

  it('reads a tarball at the path of the registry layout, with no token', async () =>
  {
    const recording = createRecordingFetch([new Response('bytes'), new Response('', { status: 404 })]);
    const client = createRegistryClient({ baseUrl: 'https://r.test', fetch: recording.fetch, token: 'bell_cli_x' });
    const tarball = { name: parseNameOrThrow('acme__file_path'), version: versionSchema.parse('1.2.3') };

    const found = await client.fetchTarball(tarball);
    const missing = await client.fetchTarball(tarball);

    expect(found.success ? await found.value.text() : '').toBe('bytes');
    expect(missing.success ? '' : missing.error.code).toBe('not-found');
    expect(recording.seen[0]?.url).toBe('https://r.test/registry/tarballs/acme__file_path/1.2.3.tgz');
    expect(recording.seen[0]?.init.headers).toBeUndefined();
  });

  it('reads a toolchain archive at the path of the registry layout, and answers toolchain-not-found on 404', async () =>
  {
    const recording = createRecordingFetch([new Response('bytes'), new Response('', { status: 404 })]);
    const client = createRegistryClient({ baseUrl: 'https://r.test', fetch: recording.fetch, token: null });
    const toolchain = {
      target: toolchainTargetSchema.parse('x86_64-linux'),
      rattle: rattleRevisionSchema.parse('a'.repeat(40)),
    };

    const found = await client.fetchToolchainArchive(toolchain);
    const missing = await client.fetchToolchainArchive(toolchain);

    expect(found.success ? await found.value.text() : '').toBe('bytes');
    expect(missing.success ? '' : missing.error.code).toBe('toolchain-not-found');
    expect(recording.seen[0]?.url).toBe(`https://r.test/registry/toolchains/x86_64-linux/${'a'.repeat(40)}.tgz`);
  });

  it('reads the archive of a tested toolchain at its own path, and answers toolchain-not-found on 404', async () =>
  {
    const recording = createRecordingFetch([new Response('bytes'), new Response('', { status: 404 })]);
    const client = createRegistryClient({ baseUrl: 'https://r.test', fetch: recording.fetch, token: null });
    const toolchain = {
      target: testedToolchainTargetSchema.parse('aarch64-darwin'),
      rattle: rattleRevisionSchema.parse('a'.repeat(40)),
      integrity: integritySchema.parse(`sha256-${Buffer.alloc(32, 0xab).toString('base64')}`),
    };

    const found = await client.fetchTestedToolchainArchive(toolchain);
    const missing = await client.fetchTestedToolchainArchive(toolchain);

    expect(found.success ? await found.value.text() : '').toBe('bytes');
    expect(missing.success ? '' : missing.error.code).toBe('toolchain-not-found');
    expect(recording.seen[0]?.url).toBe(
      `https://r.test/registry/tested-toolchains/aarch64-darwin/${'a'.repeat(40)}/${'ab'.repeat(32)}.tgz`,
    );
  });

  it('reads a proof kit archive at the path of the registry layout, and answers proof-kit-not-found on 404', async () =>
  {
    const recording = createRecordingFetch([new Response('bytes'), new Response('', { status: 404 })]);
    const client = createRegistryClient({ baseUrl: 'https://r.test', fetch: recording.fetch, token: null });
    const proofKit = {
      target: toolchainTargetSchema.parse('x86_64-linux'),
      rattle: rattleRevisionSchema.parse('a'.repeat(40)),
      proofKitIntegrity: integritySchema.parse(`sha256-${Buffer.alloc(32, 0xab).toString('base64')}`),
    };

    const found = await client.fetchProofKitArchive(proofKit);
    const missing = await client.fetchProofKitArchive(proofKit);

    expect(found.success ? await found.value.text() : '').toBe('bytes');
    expect(missing.success ? '' : missing.error.code).toBe('proof-kit-not-found');
    expect(recording.seen[0]?.url).toBe(
      `https://r.test/registry/proof-kits/x86_64-linux/${'a'.repeat(40)}/${'ab'.repeat(32)}.tar.zst`,
    );
  });

  it.each([
    '../../tokens',
    '../../api/v1/tokens',
  ])('keeps the route path of a file read for the hostile path %j and sends it as the path query value', async (path) =>
  {
    const file = { path: path, sizeBytes: 0, content: { kind: 'text', text: '' } };
    const recording = createRecordingFetch([Response.json(file)]);
    const client = createRegistryClient({ baseUrl: 'https://r.test', fetch: recording.fetch, token: null });

    await client.packages.getVersionFile({
      name: parseNameOrThrow('acme__file_path'),
      version: versionSchema.parse('1.2.3'),
      path: path,
    });

    const url = new URL(recording.seen[0]?.url ?? '');

    expect(url.pathname).toBe('/api/v1/packages/acme__file_path/versions/1.2.3/file');
    expect(url.searchParams.get('path')).toBe(path);
  });
});

describe('loadEveryCursorPage', () =>
{
  type NumberPage = { numbers: number[]; nextCursor: string | null; };

  const pickNumbers = (page: NumberPage): number[] =>
  {
    return page.numbers;
  };

  it('follows nextCursor from the first page until it is null and gathers the items in order', async () =>
  {
    const pages: Record<string, NumberPage> = {
      first: { numbers: [1, 2], nextCursor: 'second' },
      second: { numbers: [3], nextCursor: 'third' },
      third: { numbers: [4], nextCursor: null },
    };
    const cursors: (string | null)[] = [];

    const loadPage = (cursor: string | null): Promise<BellResult<NumberPage>> =>
    {
      cursors.push(cursor);

      return Promise.resolve({ success: true, value: pages[cursor ?? 'first'] ?? { numbers: [], nextCursor: null } });
    };

    expect(await loadEveryCursorPage({ loadPage: loadPage, pickItems: pickNumbers })).toEqual({
      success: true,
      value: [1, 2, 3, 4],
    });
    expect(cursors).toEqual([null, 'second', 'third']);
  });

  it('answers the first failure of a page and loads no page after it', async () =>
  {
    const error: BellError = { code: 'internal', message: 'The page failed.', fix: 'Try again.' };
    const cursors: (string | null)[] = [];

    const loadPage = (cursor: string | null): Promise<BellResult<NumberPage>> =>
    {
      cursors.push(cursor);

      if (cursor === null)
      {
        return Promise.resolve({ success: true, value: { numbers: [1], nextCursor: 'second' } });
      }

      return Promise.resolve({ success: false, error: error });
    };

    expect(await loadEveryCursorPage({ loadPage: loadPage, pickItems: pickNumbers })).toEqual({
      success: false,
      error: error,
    });
    expect(cursors).toEqual([null, 'second']);
  });
});
