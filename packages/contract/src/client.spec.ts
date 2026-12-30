import { describe, expect, it, onTestFinished, vi } from 'vitest';

import type { ServedProgram } from './checks.ts';
import type { RegistryClient } from './client.ts';
import type { BellError, BellResult } from './errors.ts';
import type { CompilerArchive } from './listed-toolchains.ts';
import type { PackageName } from './names.ts';

import { createRegistryClient, loadEveryCursorPage } from './client.ts';
import { buildSpecFoundationCompiler } from './compilers.fixtures.ts';
import { compilerTargetSchema, formatCompilerKey } from './compilers.ts';
import { bellErrorStatus } from './errors.ts';
import { parsePackageName, programNameSchema } from './names.ts';
import { routeGroups } from './routes/groups.ts';
import { rattleRevisionSchema, toolchainTargetSchema } from './toolchains.ts';
import { integritySchema, versionSchema } from './versions.ts';

type SeenRequest = {
  url: string;
  init: RequestInit;
};

// A fetch that records each request and answers with the next answer of the list, or fails with it when it is an error.
const createRecordingFetch = (answers: (Response | Error)[]): { fetch: typeof fetch; seen: SeenRequest[]; } =>
{
  const seen: SeenRequest[] = [];
  const queue = [...answers];

  const recordingFetch = (input: string | URL | Request, init?: RequestInit): Promise<Response> =>
  {
    seen.push({ url: input instanceof Request ? input.url : String(input), init: init ?? {} });

    const answer = queue.shift() ?? new Error('network down');

    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
  };

  return { fetch: recordingFetch, seen: seen };
};

const createSpecClient = (
  answers: (Response | Error)[],
  token: string | null = null,
): { client: RegistryClient; seen: SeenRequest[]; } =>
{
  const recording = createRecordingFetch(answers);
  const client = createRegistryClient({ baseUrl: 'https://r.test', fetch: recording.fetch, token: token });

  return { client: client, seen: recording.seen };
};

// The connection breaks after the headers and the first bytes of the body.
const buildBrokenAnswer = (status: number): Response =>
{
  const body = new ReadableStream<Uint8Array>({
    start: (controller) =>
    {
      controller.enqueue(new TextEncoder().encode('{"ok":'));
    },
    pull: (controller) =>
    {
      controller.error(new TypeError('terminated'));
    },
  });

  return new Response(body, { status: status });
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

const proofKit = {
  target: toolchainTargetSchema.parse('x86_64-linux'),
  rattle: rattleRevisionSchema.parse('a'.repeat(40)),
  proofKitIntegrity: integritySchema.parse(`sha256-${Buffer.alloc(32, 0xab).toString('base64')}`),
};
const PROOF_KIT_URL = `https://r.test/registry/proof-kits/x86_64-linux/${'a'.repeat(40)}/${'ab'.repeat(32)}.tar.zst`;

const compilerArchive: CompilerArchive = {
  compiler: buildSpecFoundationCompiler(),
  kind: 'proof-kit',
  integrity: proofKit.proofKitIntegrity,
};
const compilerKey = formatCompilerKey(compilerArchive.compiler);
const COMPILER_ARCHIVE_URL = `https://r.test/registry/compilers/${compilerKey}/proof-kit/${'ab'.repeat(32)}.tar.zst`;

const servedProgram: ServedProgram = {
  state: 'served',
  name: programNameSchema.parse('serve'),
  target: compilerTargetSchema.parse('x86_64-linux'),
  integrity: proofKit.proofKitIntegrity,
  sizeBytes: 7,
  path: '/registry/programs/serve?generation=2&part=a',
  licensesPath: '/registry/program-licenses/serve.txt',
};
const PROGRAM_TEXT = 'program serve of acme__http 1.2.0';

// The error the client answers for the refusal of an archive of a compiler; null when it takes the answer for the
// archive.
const fetchRefusedArchive = async (refusal: Response): Promise<BellError | null> =>
{
  const { client } = createSpecClient([refusal]);
  const answer = await client.fetchCompilerArchive(compilerArchive);

  return answer.success ? null : answer.error;
};

describe('createRegistryClient', () =>
{
  it('fills the path, sends the other fields of a GET as its query, and the token as a bearer', async () =>
  {
    const { client, seen } = createSpecClient([Response.json({ packages: [], nextCursor: null })], 'bell_cli_x');

    const answer = await client.packages.listPackages({ query: 'ser', cursor: null });

    expect(answer).toEqual({ success: true, value: { packages: [], nextCursor: null } });
    expect(seen[0]?.url).toBe('https://r.test/api/v1/packages?query=ser');
    expect(seen[0]?.init.headers).toMatchObject({ authorization: 'Bearer bell_cli_x' });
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
    const { client } = createSpecClient([Response.json(error, { status: 409 })]);

    expect(await client.system.getHealth({})).toEqual({ success: false, error: error });
  });

  it('tells a broken connection and a bad gateway from an unreadable success', async () =>
  {
    const { client } = createSpecClient([
      new Error('network down'),
      Response.json({ ok: 'yes' }),
      new Response('oops'),
      new Response('oops', { status: 502 }),
    ]);

    const unreachable = await client.system.getHealth({});
    const unreadable = await client.system.getHealth({});
    const notJson = await client.system.getHealth({});
    const gateway = await client.system.getHealth({});

    expect(unreachable.success ? '' : unreachable.error.code).toBe('registry-unreachable');
    expect(unreadable.success ? '' : unreadable.error.code).toBe('internal');
    expect(notJson.success ? '' : notJson.error.code).toBe('internal');
    expect(gateway.success ? '' : gateway.error.code).toBe('registry-unreachable');
    expect(gateway.success ? '' : gateway.error.message).toContain('502');
    expect(gateway.success ? '' : gateway.error.fix).toContain('later');
  });

  it.each([
    { cause: 'ENOTFOUND', message: 'host name', fix: 'registry URL' },
    { cause: 'EAI_AGAIN', message: 'host name', fix: 'registry URL' },
    { cause: 'ECONNREFUSED', message: 'refused', fix: 'port' },
    { cause: 'ERR_PROXY_INVALID_CONFIG', message: 'proxy', fix: 'HTTPS_PROXY' },
    { cause: 'SELF_SIGNED_CERT_IN_CHAIN', message: 'certificate', fix: 'NODE_EXTRA_CA_CERTS' },
    { cause: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', message: 'certificate', fix: 'NODE_EXTRA_CA_CERTS' },
  ])('explains $cause without printing the cause or the query of a download', async (testCase) =>
  {
    const cause = Object.assign(new Error('private details'), { code: testCase.cause });
    const { client } = createSpecClient([new TypeError('fetch failed', { cause: cause })]);

    const answer = await client.fetchProgram({ program: servedProgram, text: PROGRAM_TEXT });

    expect(answer.success ? '' : answer.error.code).toBe('registry-unreachable');
    expect(answer.success ? '' : answer.error.message).toContain(testCase.message);
    expect(answer.success ? '' : answer.error.fix).toContain(testCase.fix);
    expect(JSON.stringify(answer)).not.toMatch(/private details|\?/u);
  });

  it.each<{ code: string; address: string; call: (client: RegistryClient) => Promise<BellResult<unknown>>; }>([
    {
      code: 'CERT_NOT_YET_VALID',
      address: 'https://r.test/api/v1/health',
      call: (client) => client.system.getHealth({}),
    },
    {
      code: 'CERT_HAS_EXPIRED',
      // Without the query of its path, which can hold a signature.
      address: 'https://r.test/registry/programs/serve',
      call: (client) => client.fetchProgram({ program: servedProgram, text: PROGRAM_TEXT }),
    },
  ])('names the clock where the connection to $address fails with $code', async (testCase) =>
  {
    const cause = Object.assign(new Error('a certificate is not valid'), { code: testCase.code });
    const { client } = createSpecClient([new TypeError('fetch failed', { cause: cause })]);

    expect(await testCase.call(client)).toEqual({
      success: false,
      error: {
        code: 'registry-unreachable',
        message:
          `The connection to ${testCase.address} failed: by the clock of this machine, a certificate on the way is not valid.`,
        fix:
          'Set the clock of this machine to the right time, then run the command again. If the clock is right already, report this message to the maintainers of rattlebell.',
      },
    });
  });

  it.each([200, 502])('answers registry-unreachable when the body of a %i breaks off', async (status) =>
  {
    const { client } = createSpecClient([buildBrokenAnswer(status)]);

    const answer = await client.system.getHealth({});

    expect(answer.success ? '' : answer.error.code).toBe('registry-unreachable');
  });

  it('holds a client for every route group of the table, the downloads among them', async () =>
  {
    const downloads = {
      weeklyDownloads: 3,
      weeklyVersionDownloads: { '1.2.3': 3 },
      totalWeeklyDownloads: 40,
      totalWeeklyVersionDownloads: { '1.2.3': 40 },
      dailyDownloads: [{ day: '2026-12-19', downloads: 3 }],
    };
    const { client, seen } = createSpecClient([Response.json(downloads)]);

    expect(Object.keys(client).toSorted()).toEqual([
      ...Object.keys(routeGroups),
      'fetchTarball',
      'fetchCompilerArchive',
      'fetchProgram',
      'fetchToolchainArchive',
      'fetchProofKitArchive',
    ].toSorted());
    expect(await client.downloads.getPackageDownloads({ name: parseNameOrThrow('acme__file_path') })).toEqual({
      success: true,
      value: downloads,
    });
    expect(seen[0]?.url).toBe('https://r.test/api/v1/packages/acme__file_path/downloads');
  });

  it('builds the URL of a navigation route and sends nothing', () =>
  {
    const { client, seen } = createSpecClient([]);

    expect(client.auth.startGithubLogin({ returnTo: '/account' })).toBe(
      'https://r.test/api/v1/auth/github/start?returnTo=%2Faccount',
    );
    expect(seen).toEqual([]);
  });

  it.each([
    { isCi: false, url: 'https://r.test/registry/tarballs/acme__file_path/1.2.3.tgz' },
    { isCi: true, url: 'https://r.test/registry/ci/tarballs/acme__file_path/1.2.3.tgz' },
  ])('reads a tarball at the path of the registry layout, with no token, where isCi is $isCi', async (testCase) =>
  {
    const { client, seen } = createSpecClient([new Response('bytes'), new Response('', { status: 404 })], 'bell_cli_x');
    const tarball = {
      name: parseNameOrThrow('acme__file_path'),
      version: versionSchema.parse('1.2.3'),
      isCi: testCase.isCi,
    };

    const found = await client.fetchTarball(tarball);
    const missing = await client.fetchTarball(tarball);

    expect(found.success ? await found.value.text() : '').toBe('bytes');
    expect(missing.success ? '' : missing.error.code).toBe('not-found');
    expect(missing.success ? '' : missing.error.message).toContain(` ${testCase.url} `);
    expect(seen.map((request) => request.url)).toEqual([testCase.url, testCase.url]);
    expect(seen[0]?.init.headers).toBeUndefined();
  });

  it('reads a toolchain archive at the path of the registry layout, and answers toolchain-not-found on 404', async () =>
  {
    const { client, seen } = createSpecClient([new Response('bytes'), new Response('', { status: 404 })]);
    const toolchain = {
      target: toolchainTargetSchema.parse('x86_64-linux'),
      rattle: rattleRevisionSchema.parse('a'.repeat(40)),
    };

    const found = await client.fetchToolchainArchive(toolchain);
    const missing = await client.fetchToolchainArchive(toolchain);

    expect(found.success ? await found.value.text() : '').toBe('bytes');
    expect(missing.success ? '' : missing.error.code).toBe('toolchain-not-found');
    expect(seen[0]?.url).toBe(`https://r.test/registry/toolchains/x86_64-linux/${'a'.repeat(40)}.tgz`);
  });

  it.each([
    { status: 410, tarball: 'not-found', archive: 'toolchain-not-found' },
    { status: 403, tarball: 'internal', archive: 'internal' },
    { status: 408, tarball: 'registry-unreachable', archive: 'registry-unreachable' },
    { status: 429, tarball: 'rate-limited', archive: 'rate-limited' },
    { status: 503, tarball: 'registry-unreachable', archive: 'registry-unreachable' },
  ])('does not mistake a refusal for a missing file on status $status', async (testCase) =>
  {
    const refusal = new Response('refused', { status: testCase.status });
    const { client } = createSpecClient([refusal, refusal.clone()]);

    const tarball = await client.fetchTarball({
      name: parseNameOrThrow('json'),
      version: versionSchema.parse('1.2.3'),
      isCi: false,
    });
    const archive = await client.fetchToolchainArchive(proofKit);

    expect(tarball).toMatchObject({ success: false, error: { code: testCase.tarball } });
    expect(archive).toMatchObject({ success: false, error: { code: testCase.archive } });
    if (testCase.status !== 410)
    {
      expect(JSON.stringify([tarball, archive])).not.toMatch(/unpublished|lockfile|toolchain ls/u);
    }
  });

  it('keeps the explanation of a refusal the registry gives as JSON', async () =>
  {
    const error = { code: 'rate-limited', message: 'Too many requests.', fix: 'Wait a minute.' };
    const { client } = createSpecClient([Response.json(error, { status: 429 })]);

    expect(await client.fetchToolchainArchive(proofKit)).toEqual({ success: false, error: error });
  });

  it('reads a proof kit archive at the path of the registry layout', async () =>
  {
    const { client, seen } = createSpecClient([new Response('bytes')]);

    const found = await client.fetchProofKitArchive(proofKit);

    expect(found.success ? await found.value.text() : '').toBe('bytes');
    expect(seen[0]?.url).toBe(PROOF_KIT_URL);
  });

  it('names a proof kit archive as not available in the code a bell up to 0.8.0 reads', async () =>
  {
    const { client } = createSpecClient([new Response('', { status: 503 })]);

    expect(await client.fetchProofKitArchive(proofKit)).toEqual({
      success: false,
      error: {
        code: 'proof-kit-unavailable',
        message: `The proof kit archive is not available at the moment: ${PROOF_KIT_URL} answered with the status 503.`,
        fix: 'Run the command again later; if it keeps failing, report this message to the maintainers of rattlebell.',
      },
    });
  });

  it('reads an archive of a compiler at the path of the registry layout, with no token', async () =>
  {
    const { client, seen } = createSpecClient([new Response('kit'), new Response('compiler')], 'bell_cli_x');

    const foundKit = await client.fetchCompilerArchive(compilerArchive);
    const foundBuild = await client.fetchCompilerArchive({ ...compilerArchive, kind: 'build' });

    expect(foundKit.success ? await foundKit.value.text() : '').toBe('kit');
    expect(foundBuild.success ? await foundBuild.value.text() : '').toBe('compiler');
    expect(seen.map((request) => request.url)).toEqual([
      COMPILER_ARCHIVE_URL,
      COMPILER_ARCHIVE_URL.replace('/proof-kit/', '/build/'),
    ]);
    expect(seen[0]?.init.headers).toBeUndefined();
  });

  it('asks the registry for the rest of the same compiler archive without sending a token', async () =>
  {
    const { client, seen } = createSpecClient([new Response('end', { status: 206 })], 'bell_cli_x');

    const answer = await client.fetchCompilerArchive(compilerArchive, 1024);

    expect(answer.success ? await answer.value.text() : '').toBe('end');
    expect(seen).toEqual([{ url: COMPILER_ARCHIVE_URL, init: { headers: { range: 'bytes=1024-' } } }]);
  });

  it.each([
    { code: 'toolchain-not-found', status: bellErrorStatus['toolchain-not-found'] },
    { code: 'toolchain-unavailable', status: bellErrorStatus['toolchain-unavailable'] },
  ])('answers a refused archive with the BellError $code of the registry', async (testCase) =>
  {
    const error = { code: testCase.code, message: 'What the registry says.', fix: 'What the registry advises.' };

    expect(await fetchRefusedArchive(Response.json(error, { status: testCase.status }))).toEqual(error);
  });

  const readableError = JSON.stringify({ code: 'toolchain-not-found', message: 'No kit.', fix: 'None.' });
  const jsonHeaders = { 'content-type': 'application/json; charset=utf-8' };

  it.each<{ case: string; body: string | null; headers: Record<string, string>; }>([
    { case: 'no body', body: null, headers: {} },
    { case: 'the XML of a bucket', body: '<Error/>', headers: { 'content-type': 'application/xml' } },
    { case: 'a BellError of another content type', body: readableError, headers: { 'content-type': 'text/plain' } },
    { case: 'JSON that is no BellError', body: '{"message":"Not Found"}', headers: jsonHeaders },
    { case: 'broken JSON', body: '{', headers: jsonHeaders },
    { case: 'a BellError past the bound', body: `${readableError}${' '.repeat(64 * 1024)}`, headers: jsonHeaders },
  ])('answers toolchain-unavailable with the address and the status for a refusal with $case', async (testCase) =>
  {
    const refusal = new Response(testCase.body, { status: 403, headers: testCase.headers });

    expect(await fetchRefusedArchive(refusal)).toEqual({
      code: 'toolchain-unavailable',
      message:
        `The proof kit archive of Rattle Foundation 0.1.0-preview.3 is not available at the moment: ${COMPILER_ARCHIVE_URL} answered with the status 403.`,
      fix: 'Run the command again later; if it keeps failing, report this message to the maintainers of rattlebell.',
    });
  });

  it('takes no message and no fix from the host a redirect led to, and names its address without the query', async () =>
  {
    const refusal = new Response(readableError, { status: 404, headers: jsonHeaders });
    Object.defineProperty(refusal, 'url', { value: 'https://assets.test/kit.tar.zst?sig=secret#part' });
    Object.defineProperty(refusal, 'redirected', { value: true });

    expect(await fetchRefusedArchive(refusal)).toEqual({
      code: 'toolchain-unavailable',
      message:
        'The proof kit archive of Rattle Foundation 0.1.0-preview.3 is not available at the moment: https://assets.test/kit.tar.zst answered with the status 404.',
      fix: 'Run the command again later; if it keeps failing, report this message to the maintainers of rattlebell.',
    });
  });

  // Each holds a whole BellError, so only the deadline keeps it from being the answer.
  it.each([
    { case: 'stalls', dripEveryMs: null },
    { case: 'drips', dripEveryMs: 1000 },
  ])('gives up the body of a refusal that $case after 5 seconds, and cancels it', async (testCase) =>
  {
    vi.useFakeTimers();
    onTestFinished(() =>
    {
      vi.useRealTimers();
    });

    const cancel = vi.fn();
    let dripTimer: ReturnType<typeof setInterval> | undefined;
    const body = new ReadableStream<Uint8Array>({
      start: (controller) =>
      {
        controller.enqueue(new TextEncoder().encode(readableError));

        if (testCase.dripEveryMs !== null)
        {
          dripTimer = setInterval(() =>
          {
            controller.enqueue(new TextEncoder().encode(' '));
          }, testCase.dripEveryMs);
        }
      },
      cancel: () =>
      {
        clearInterval(dripTimer);
        cancel();
      },
    });
    const settled = vi.fn();
    const refused = fetchRefusedArchive(new Response(body, { status: 503, headers: jsonHeaders })).then((error) =>
    {
      settled();

      return error;
    });

    await vi.advanceTimersByTimeAsync(4999);
    expect(settled).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toHaveBeenCalledOnce();
    expect(cancel).toHaveBeenCalledOnce();
    expect((await refused)?.code).toBe('toolchain-unavailable');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('leaves no timer behind once the body of a refusal is read', async () =>
  {
    vi.useFakeTimers();
    onTestFinished(() =>
    {
      vi.useRealTimers();
    });

    const refused = await fetchRefusedArchive(new Response(readableError, { status: 404, headers: jsonHeaders }));

    expect(refused?.code).toBe('toolchain-not-found');
    expect(vi.getTimerCount()).toBe(0);
  });

  // The fetch follows a redirect with the options of the request, so options without a token send none there either.
  it('reads a program at the path of its entry, query included, and gives the fetch no token to send', async () =>
  {
    const { client, seen } = createSpecClient([new Response('program')], 'bell_cli_x');

    const found = await client.fetchProgram({ program: servedProgram, text: PROGRAM_TEXT });

    expect(found.success ? await found.value.text() : '').toBe('program');
    expect(seen).toEqual([{ url: `https://r.test${servedProgram.path}`, init: {} }]);
  });

  // An open body nobody reads holds the process of the client until its connection ends.
  it.each<{ download: string; fetchArchive: (client: RegistryClient) => Promise<BellResult<Response>>; }>([
    { download: 'archive of a compiler', fetchArchive: (client) => client.fetchCompilerArchive(compilerArchive) },
    { download: 'toolchain', fetchArchive: (client) => client.fetchToolchainArchive(proofKit) },
    {
      download: 'tarball',
      fetchArchive: (client) =>
      {
        return client.fetchTarball({
          name: parseNameOrThrow('json'),
          version: versionSchema.parse('1.2.3'),
          isCi: false,
        });
      },
    },
  ])('cancels the body of a refusal it does not read, of a $download', async (testCase) =>
  {
    const cancel = vi.fn();
    const body = new ReadableStream({ cancel: cancel });
    const refusal = new Response(body, { status: 403, headers: { 'content-type': 'application/xml' } });
    const { client } = createSpecClient([refusal]);

    const refused = await testCase.fetchArchive(client);

    expect(refused.success).toBe(false);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it.each<{ download: string; url: string; fetchFile: (client: RegistryClient) => Promise<BellResult<Response>>; }>([
    {
      download: 'proof kit archive of Rattle Foundation 0.1.0-preview.3',
      url: COMPILER_ARCHIVE_URL,
      fetchFile: (client) => client.fetchCompilerArchive(compilerArchive),
    },
    {
      download: PROGRAM_TEXT,
      // Without the query of its path, which can hold a signature.
      url: 'https://r.test/registry/programs/serve',
      fetchFile: (client) => client.fetchProgram({ program: servedProgram, text: PROGRAM_TEXT }),
    },
  ])('names the registry and any host behind it where the $download got no answer', async (testCase) =>
  {
    const { client } = createSpecClient([new Error('network down')]);

    expect(await testCase.fetchFile(client)).toEqual({
      success: false,
      error: {
        code: 'registry-unreachable',
        message:
          `The download of the ${testCase.download} at ${testCase.url} got no answer, from the registry or from the host it may send the download on to.`,
        fix:
          'Check the registry URL and that the network connection reaches both the registry and the host it may send the download on to, such as GitHub for an archive of a compiler, then run the command again.',
      },
    });
  });

  it('names the registry alone where a toolchain got no answer', async () =>
  {
    const { client } = createSpecClient([new Error('network down')]);

    const unanswered = await client.fetchToolchainArchive(proofKit);

    expect(unanswered.success ? '' : unanswered.error.message).toMatch(/^The registry did not answer at /u);
  });

  it.each([
    '../../tokens',
    '../../api/v1/tokens',
  ])('keeps the route path of a file read for the hostile path %j and sends it as the path query value', async (path) =>
  {
    const file = { path: path, sizeBytes: 0, content: { kind: 'text', text: '' } };
    const { client, seen } = createSpecClient([Response.json(file)]);

    await client.packages.getVersionFile({
      name: parseNameOrThrow('acme__file_path'),
      version: versionSchema.parse('1.2.3'),
      path: path,
    });

    const url = new URL(seen[0]?.url ?? '');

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
