import { beforeEach, describe, expect, it } from 'vitest';

import type { FakeRegistryRequest } from '@rattlebell/contract/client.fixtures';
import type { BellErrorCode } from '@rattlebell/contract/errors';

import { startLoopbackServer } from '@rattlebell/child-process/loopback-server.fixtures';
import {
  buildBytesAnswer,
  buildJsonAnswer,
  fakeRegistry,
  UNREACHABLE_ANSWER,
} from '@rattlebell/contract/client.fixtures';
import { functionSearchTextSchema, functionTypeTextSchema } from '@rattlebell/contract/function-search';
import { packageNameSchema } from '@rattlebell/contract/names';
import { buildSpecProgramCheck, buildSpecServedProgram } from '@rattlebell/contract/package-document.fixtures';
import { packageSearchTextSchema } from '@rattlebell/contract/package-search';
import { buildCiTarballPath, buildTarballPath } from '@rattlebell/contract/registry-layout';
import { versionSchema } from '@rattlebell/contract/versions';

import type { ReadingToken } from './reading-token.ts';
import type { RegistryReading } from './registry-reading.ts';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { SPEC_REGISTRY_URL } from '../testing/command-context.ts';
import {
  buildSpecErrorAnswer,
  buildSpecMemberDocumentPath,
  buildSpecMemberTarballPath,
  buildSpecStoredTarballPath,
  findSpecSecrets,
  listSpecPublicRequests,
  listSpecRequestedPaths,
  serveSpecMemberScopes,
  serveSpecNoMemberPackage,
  serveSpecNoPublicPackage,
  serveSpecPrivateDocument,
  serveSpecPrivateReleases,
  signSpecProgram,
  SPEC_LOGIN_TOKEN,
  SPEC_MEMBER_SCOPES_PATH,
  SPEC_MEMBER_SCOPES_ROUTE,
  SPEC_READ_TOKEN,
  SPEC_SIGNATURE,
} from '../testing/private-packages.ts';
import { buildSpecDocumentRoute, serveSpecPackage } from '../testing/served-answers.ts';
import { PRIVATE_PACKAGE_HINT } from './missing-package.ts';
import { createRegistryReading } from './registry-reading.ts';
import { listServedPrograms } from './signed-programs.ts';

const secretName = packageNameSchema.parse('acme__secret');
const publicName = packageNameSchema.parse('acme__http');
const flatName = packageNameSchema.parse('json');
const firstVersion = versionSchema.parse('1.0.0');

const secretDocumentPath = buildSpecMemberDocumentPath(secretName);
const secretTarballPath = buildSpecMemberTarballPath(secretName, firstVersion);
const secretFilePath = buildSpecStoredTarballPath(secretName, firstVersion);

const secretTarball = { name: secretName, version: firstVersion, isCi: false };

type SpecReading = {
  reading: RegistryReading;
  client: ReturnType<RegistryReading['openClient']>;
  notices: string[];
};

const specLogin: ReadingToken = { origin: 'login', secret: SPEC_LOGIN_TOKEN };

const openSpecReading = (
  readingToken: ReadingToken | null = specLogin,
  fetch: typeof globalThis.fetch = fakeRegistry.fetch,
): SpecReading =>
{
  const notices: string[] = [];
  const reading = createRegistryReading({
    registryUrl: SPEC_REGISTRY_URL,
    token: readingToken?.origin === 'read-token' ? null : readingToken?.secret ?? null,
    readingToken: readingToken,
    reportNotice: (text) =>
    {
      notices.push(text);
    },
  });

  return { reading: reading, client: reading.openClient(fetch), notices: notices };
};

type SpecDownload = { url: string; authorization: string | null; redirect: string | undefined; };

// A logged in reading that records in full each request for a file, which the fakeRegistry records by its path alone.
const openRecordedReading = (): SpecReading & { downloads: SpecDownload[]; } =>
{
  const downloads: SpecDownload[] = [];
  const opened = openSpecReading(specLogin, (input, init) =>
  {
    if (typeof input === 'string' && !input.startsWith(`${SPEC_REGISTRY_URL}/api/v1/`))
    {
      downloads.push({
        url: input,
        authorization: new Headers(init?.headers).get('authorization'),
        redirect: init?.redirect,
      });
    }

    return fakeRegistry.fetch(input, init);
  });

  return { ...opened, downloads: downloads };
};

beforeEach(() =>
{
  fakeRegistry.reset();
});

describe('createRegistryReading', () =>
{
  it('ends the transfer of a refused tarball, so a body that never ends holds no command', async () =>
  {
    const transferEnd = Promise.withResolvers<null>();
    const url = await startLoopbackServer((_, response) =>
    {
      response.on('close', () =>
      {
        transferEnd.resolve(null);
      });
      response.writeHead(404);
      response.write('the start of a body');
    });
    const client = createRegistryReading({
      registryUrl: new URL(url).origin,
      token: null,
      readingToken: null,
      reportNotice: () => undefined,
    }).openClient(fetch);

    const refused = await client.fetchTarball({
      name: packageNameSchema.parse('json'),
      version: versionSchema.parse('1.2.3'),
      isCi: false,
    });

    expect(refused.success ? null : refused.error.code).toBe('not-found');
    await expect(transferEnd.promise).resolves.toBeNull();
  });
});

describe('a run without private packages', () =>
{
  const names = [flatName, publicName];

  const readBoth = async (client: SpecReading['client']): Promise<void> =>
  {
    for (const name of names)
    {
      getSpecValue(await client.packages.getPackageDocument({ name: name }));
      getSpecValue(await client.fetchTarball({ name: name, version: firstVersion, isCi: true }));
      getSpecValue(await client.fetchTarball({ name: name, version: firstVersion, isCi: false }));
    }
  };

  const publicRequests: FakeRegistryRequest[] = names.flatMap((name) =>
  {
    return [
      { method: 'GET', path: `/api/v1/packages/${name}/document`, authorization: null },
      { method: 'GET', path: buildCiTarballPath(name, firstVersion), authorization: null },
      { method: 'GET', path: buildTarballPath(name, firstVersion), authorization: null },
    ];
  });

  beforeEach(() =>
  {
    for (const name of names)
    {
      serveSpecPackage(name);
      fakeRegistry.answerRoute(`GET ${buildCiTarballPath(name, firstVersion)}`, [
        buildBytesAnswer(200, Buffer.from('tarball')),
      ]);
    }
  });

  it('asks the public routes alone where it has no token', async () =>
  {
    await readBoth(openSpecReading(null).client);

    expect(fakeRegistry.requests).toEqual(publicRequests);
  });

  it.each([
    { title: 'an account without a scope', answer: buildJsonAnswer(200, { scopes: [] }) },
    { title: 'a registry without the member routes', answer: buildSpecErrorAnswer('not-found') },
    { title: 'a ci token', answer: buildSpecErrorAnswer('token-kind-refused') },
  ])('asks for its scopes once, and else as without a token, for $title', async ({ answer }) =>
  {
    fakeRegistry.answerRoute(SPEC_MEMBER_SCOPES_ROUTE, [answer]);
    const { client, notices } = openSpecReading();

    await readBoth(client);

    expect(listSpecRequestedPaths()).toEqual([
      ...publicRequests.slice(0, 3).map((request) => request.path),
      SPEC_MEMBER_SCOPES_PATH,
      ...publicRequests.slice(3).map((request) => request.path),
    ]);
    expect(notices).toEqual([]);
  });

  it('asks for no scopes for a name without one', async () =>
  {
    const { client } = openSpecReading();

    getSpecValue(await client.packages.getPackageDocument({ name: flatName }));

    expect(listSpecRequestedPaths()).toEqual([`/api/v1/packages/${flatName}/document`]);
  });
});

describe('the scopes of a run', () =>
{
  it('are asked for once by calls at the same time and by every client, with the reading token', async () =>
  {
    serveSpecMemberScopes(['acme']);
    const { reading, client } = openSpecReading({ origin: 'read-token', secret: SPEC_READ_TOKEN });

    const answers = await Promise.all([client.members.listMemberScopes({}), client.members.listMemberScopes({})]);
    answers.push(await reading.openClient(fakeRegistry.fetch).members.listMemberScopes({}));

    expect(answers.map((answer) => getSpecValue(answer))).toEqual(
      answers.map(() => ({ scopes: [{ scope: 'acme' }] })),
    );
    expect(fakeRegistry.requests).toEqual([
      { method: 'GET', path: SPEC_MEMBER_SCOPES_PATH, authorization: `Bearer ${SPEC_READ_TOKEN}` },
    ]);
  });

  it('are none without a request where the run has no token', async () =>
  {
    expect(getSpecValue(await openSpecReading(null).client.members.listMemberScopes({}))).toEqual({ scopes: [] });
    expect(fakeRegistry.requests).toEqual([]);
  });

  it('are asked for again after a failure', async () =>
  {
    fakeRegistry.answerRoute(SPEC_MEMBER_SCOPES_ROUTE, [UNREACHABLE_ANSWER, buildJsonAnswer(200, { scopes: [] })]);
    const { client } = openSpecReading();

    expect(getSpecError(await client.members.listMemberScopes({})).code).toBe('registry-unreachable');
    expect(getSpecValue(await client.members.listMemberScopes({}))).toEqual({ scopes: [] });
  });

  it.each(
    [
      { origin: 'login', text: 'bell login' },
      { origin: 'environment-token', text: 'RATTLEBELL_TOKEN' },
    ] as const,
  )('are none after a refused token of the origin $origin, told once a run', async ({ origin, text }) =>
  {
    fakeRegistry.answerRoute(SPEC_MEMBER_SCOPES_ROUTE, [buildSpecErrorAnswer('unauthenticated')]);
    serveSpecPackage(publicName);
    const { reading, client, notices } = openSpecReading({ origin: origin, secret: SPEC_LOGIN_TOKEN });
    const otherClient = reading.openClient(fakeRegistry.fetch);

    await Promise.all([client, otherClient].map(async (each) =>
    {
      getSpecValue(await each.packages.getPackageDocument({ name: publicName }));
    }));

    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain(text);
    expect(findSpecSecrets(notices.join())).toEqual([]);
  });

  it.each<{ origin: ReadingToken['origin']; code: BellErrorCode; }>([
    { origin: 'read-token', code: 'unauthenticated' },
    { origin: 'read-token', code: 'rate-limited' },
    { origin: 'login', code: 'internal' },
  ])('stop every read of a scoped name after $code for a token of the origin $origin', async ({ origin, code }) =>
  {
    fakeRegistry.answerRoute(SPEC_MEMBER_SCOPES_ROUTE, [buildSpecErrorAnswer(code)]);
    const { client } = openSpecReading({ origin: origin, secret: SPEC_READ_TOKEN });

    const errors = [
      getSpecError(await client.packages.getPackageDocument({ name: secretName })),
      getSpecError(await client.packages.listVersionFiles({ name: secretName, version: firstVersion })),
      getSpecError(await client.fetchTarball(secretTarball)),
    ];

    expect(errors.map((error) => error.code)).toEqual([code, code, code]);
    expect(listSpecPublicRequests(secretName)).toEqual([]);
  });
});

describe('a private package', () =>
{
  beforeEach(() =>
  {
    serveSpecMemberScopes(['acme']);
    serveSpecPrivateReleases(secretName, [{ version: '1.0.0' }]);
  });

  it('is read by its members alone', async () =>
  {
    const { client, reading } = openSpecReading();
    expect(reading.findVisibility(secretName)).toBeNull();
    expect(reading.mayBePrivate(secretName)).toBe(true);

    expect(getSpecValue(await client.packages.getPackageDocument({ name: secretName })).name).toBe(secretName);

    expect(reading.findVisibility(secretName)).toBe('private');
    expect(reading.mayBePrivate(secretName)).toBe(true);
    expect(listSpecRequestedPaths()).toEqual([SPEC_MEMBER_SCOPES_PATH, secretDocumentPath]);
  });

  it.each([
    ...(['unauthenticated', 'token-kind-refused', 'rate-limited', 'internal'] as const).map((code) =>
    {
      return { code: code, answer: buildSpecErrorAnswer(code) };
    }),
    { code: 'registry-unreachable', answer: UNREACHABLE_ANSWER },
  ])('is asked of nobody else after $code of the member route', async ({ code, answer }) =>
  {
    fakeRegistry.answerRoute(`GET ${secretDocumentPath}`, [answer]);
    const { client } = openSpecReading();

    expect(getSpecError(await client.packages.getPackageDocument({ name: secretName })).code).toBe(code);
    expect(getSpecError(await client.fetchTarball(secretTarball)).code).toBe(code);
    expect(listSpecPublicRequests(secretName)).toEqual([]);
  });

  it('sends every other call to the member route of the same name, after one document', async () =>
  {
    const filesPath = `/api/v1/members/packages/${secretName}/versions/1.0.0/files`;
    fakeRegistry.answerRoute(`GET ${filesPath}`, [buildSpecErrorAnswer('internal')]);
    const { client } = openSpecReading();
    const request = { name: secretName, version: firstVersion };

    await Promise.all([client.packages.listVersionFiles(request), client.packages.listVersionFiles(request)]);

    expect(listSpecRequestedPaths()).toEqual([SPEC_MEMBER_SCOPES_PATH, secretDocumentPath, filesPath, filesPath]);
  });

  it('is refused where the members have no such route, and nothing is sent', async () =>
  {
    const { client } = openSpecReading();
    getSpecValue(await client.packages.getPackageDocument({ name: secretName }));
    fakeRegistry.requests.splice(0);

    const errors = [
      getSpecError(await client.advisories.listPackageAdvisories({ name: secretName })),
      getSpecError(await client.downloads.getPackageDownloads({ name: secretName })),
      getSpecError(await client.stars.getPackageStars({ name: secretName })),
      getSpecError(await client.stars.starPackage({ name: secretName })),
    ];

    expect(errors.map((error) => error.code)).toEqual(errors.map(() => 'invalid-request'));
    expect(errors[0]?.message).toContain('@acme/secret is a private package.');
    expect(fakeRegistry.requests).toEqual([]);
  });

  it('is no word of a public search', async () =>
  {
    const { client } = openSpecReading();

    for (const text of ['@acme/secret', 'http acme__secret'])
    {
      const page = await client.search.findPackages({ query: packageSearchTextSchema.parse(text) });

      expect(getSpecValue(page)).toEqual({ packages: [], nextCursor: null, similarPackages: [] });
    }

    expect(listSpecPublicRequests(secretName)).toEqual([]);
    expect(listSpecRequestedPaths()).not.toContain('/api/v1/package-search');
  });

  it('is nothing a public search of functions asks for', async () =>
  {
    const { client } = openSpecReading();
    const searches = [
      { query: functionSearchTextSchema.parse('open acme__secret') },
      { takes: functionTypeTextSchema.parse('&acme__secret') },
      { returns: functionTypeTextSchema.parse('Option<acme__secret>') },
    ];

    for (const search of searches)
    {
      const page = await client.search.findFunctions(search);

      expect(getSpecValue(page)).toEqual({ functions: [], isPartial: false, nextCursor: null });
    }

    expect(listSpecRequestedPaths()).not.toContain('/api/v1/function-search');
  });

  it('stands before a public package of the same name', async () =>
  {
    serveSpecPackage(secretName, { version: '9.0.0' });
    const { client } = openSpecReading();

    const document = getSpecValue(await client.packages.getPackageDocument({ name: secretName }));

    expect(document.versions.map((version) => version.version)).toEqual(['1.0.0']);
    expect(listSpecPublicRequests(secretName)).toEqual([]);
  });
});

describe('the tarball of a private package', () =>
{
  beforeEach(() =>
  {
    serveSpecMemberScopes(['acme']);
    serveSpecPrivateReleases(secretName, [{ version: '1.0.0' }]);
  });

  it.each([false, true])('comes from its signed address without a token or a redirect, with isCi %s', async (isCi) =>
  {
    const { client, downloads } = openRecordedReading();

    getSpecValue(await client.fetchTarball({ ...secretTarball, isCi: isCi }));

    expect(listSpecRequestedPaths()).toEqual([
      SPEC_MEMBER_SCOPES_PATH,
      secretDocumentPath,
      secretTarballPath,
      secretFilePath,
    ]);
    expect(downloads).toEqual([
      {
        url: `https://storage.test${secretFilePath}?signature=${SPEC_SIGNATURE}`,
        authorization: null,
        redirect: 'error',
      },
    ]);
  });

  it('gets one new address after a refused one', async () =>
  {
    fakeRegistry.answerRoute(`GET ${secretFilePath}`, [
      buildBytesAnswer(403, null),
      buildBytesAnswer(200, Buffer.from('tarball')),
    ]);
    const { client } = openSpecReading();

    getSpecValue(await client.fetchTarball(secretTarball));

    expect(listSpecRequestedPaths().slice(2)).toEqual([
      secretTarballPath,
      secretFilePath,
      secretTarballPath,
      secretFilePath,
    ]);
  });

  it.each([
    { title: 'a second refusal', answer: buildBytesAnswer(403, null), code: 'internal', count: 2 },
    { title: 'no answer', answer: UNREACHABLE_ANSWER, code: 'registry-unreachable', count: 1 },
  ])('fails after $title, and names its address without the signature', async ({ answer, code, count }) =>
  {
    fakeRegistry.answerRoute(`GET ${secretFilePath}`, [answer]);
    const { client, downloads } = openRecordedReading();

    const error = getSpecError(await client.fetchTarball(secretTarball));

    expect(error.code).toBe(code);
    expect(error.message).toContain(`https://storage.test${secretFilePath}`);
    expect(findSpecSecrets(JSON.stringify(error))).toEqual([]);
    expect(downloads).toHaveLength(count);
  });
});

describe('a program of a private package', () =>
{
  const serve = buildSpecServedProgram({ name: 'serve' });
  const { path } = serve;

  // The program as a command reads it from the document the client answers.
  const readProgram = async (client: SpecReading['client']) =>
  {
    const document = getSpecValue(await client.packages.getPackageDocument({ name: secretName }));
    const [program] = listServedPrograms(document);

    if (program === undefined)
    {
      throw new Error('The document lists no program with a file.');
    }

    return { program: program, text: 'program serve of @acme/secret 1.0.0' };
  };

  beforeEach(() =>
  {
    serveSpecMemberScopes(['acme']);
    serveSpecPrivateDocument(secretName, [
      buildSpecProgramCheck([{ dependencies: {}, programs: [signSpecProgram(serve)] }]),
    ]);
  });

  it('leaves the client without a signature, and is downloaded at a fresh one without the token', async () =>
  {
    fakeRegistry.answerRoute(`GET ${path}`, [buildBytesAnswer(200, Buffer.from('program'))]);
    const { client, downloads } = openRecordedReading();
    const file = await readProgram(client);

    expect(file.program.path).toBe(path);
    expect(findSpecSecrets(JSON.stringify(file))).toEqual([]);

    getSpecValue(await client.fetchProgram(file));

    expect(downloads).toMatchObject([
      { url: `${SPEC_REGISTRY_URL}${path}?signature=${SPEC_SIGNATURE}`, authorization: null },
    ]);
    expect(listSpecRequestedPaths()).toEqual([SPEC_MEMBER_SCOPES_PATH, secretDocumentPath, secretDocumentPath, path]);
  });

  it('fails after two refusals without a signature in the error', async () =>
  {
    fakeRegistry.answerRoute(`GET ${path}`, [buildBytesAnswer(403, null)]);
    const { client, downloads } = openRecordedReading();

    const error = getSpecError(await client.fetchProgram(await readProgram(client)));

    expect(findSpecSecrets(JSON.stringify(error))).toEqual([]);
    expect(downloads).toHaveLength(2);
  });

  it('answers program-unavailable where the registry lists it no more, and downloads nothing', async () =>
  {
    const { client, downloads } = openRecordedReading();
    const file = await readProgram(client);
    serveSpecPrivateDocument(secretName);

    expect(getSpecError(await client.fetchProgram(file)).code).toBe('program-unavailable');
    expect(downloads).toEqual([]);
  });
});

describe('a public package of a scope the run reads', () =>
{
  beforeEach(() =>
  {
    serveSpecMemberScopes(['acme']);
    serveSpecNoMemberPackage(publicName);
    serveSpecPackage(publicName);
  });

  it('is found after the members have none, and every later call goes to the public routes', async () =>
  {
    const { client, reading } = openSpecReading();

    getSpecValue(await client.packages.getPackageDocument({ name: publicName }));
    expect(reading.findVisibility(publicName)).toBe('public');
    expect(reading.mayBePrivate(publicName)).toBe(false);
    getSpecValue(await client.fetchTarball({ name: publicName, version: firstVersion, isCi: false }));

    expect(listSpecRequestedPaths()).toEqual([
      SPEC_MEMBER_SCOPES_PATH,
      buildSpecMemberDocumentPath(publicName),
      `/api/v1/packages/${publicName}/document`,
      buildTarballPath(publicName, firstVersion),
    ]);
  });

  it('is no package of the scope where another scope owns it', async () =>
  {
    // Every document of a spec belongs to the scope acme.
    const foreignName = packageNameSchema.parse('other__http');
    serveSpecMemberScopes(['other']);
    serveSpecNoMemberPackage(foreignName);
    serveSpecPackage(foreignName);
    const { client, reading } = openSpecReading();

    expect(getSpecError(await client.packages.getPackageDocument({ name: foreignName })).code).toBe('not-found');
    expect(reading.findVisibility(foreignName)).toBeNull();
  });

  it('is learned from its tarball alone too, where the run reads no private package of the scope', async () =>
  {
    const { client, reading } = openSpecReading(null);
    expect(reading.mayBePrivate(publicName)).toBe(true);

    getSpecValue(await client.fetchTarball({ name: publicName, version: firstVersion, isCi: false }));

    expect(reading.mayBePrivate(publicName)).toBe(false);
  });

  it('may stand in a search, beside a name nobody published', async () =>
  {
    fakeRegistry.answerRoute('GET /api/v1/package-search', [
      buildJsonAnswer(200, { packages: [], nextCursor: null, similarPackages: [] }),
    ]);
    serveSpecNoMemberPackage('acme__new');
    serveSpecNoPublicPackage('acme__new');
    const { client } = openSpecReading();

    getSpecValue(await client.search.findPackages({ query: packageSearchTextSchema.parse('acme__http acme__new') }));

    expect(listSpecRequestedPaths().at(-1)).toBe('/api/v1/package-search');
  });
});

describe('a missing package', () =>
{
  it.each([
    { title: 'without a login', token: null },
    { title: 'with one that reads the scope', token: specLogin },
  ])('names the way to a private one in its fix $title', async ({ token }) =>
  {
    serveSpecMemberScopes(['acme']);
    serveSpecNoMemberPackage(secretName);
    serveSpecNoPublicPackage(secretName);

    const error = getSpecError(await openSpecReading(token).client.packages.getPackageDocument({ name: secretName }));

    expect(error).toEqual({
      code: 'not-found',
      message: 'The registry answered not-found.',
      fix: `Fix not-found. ${PRIVATE_PACKAGE_HINT}`,
    });
  });

  it('has no such fix without a scope, or once the run read the package', async () =>
  {
    serveSpecNoPublicPackage(flatName);
    serveSpecPackage(publicName);
    fakeRegistry.answerRoute(`GET ${buildTarballPath(publicName, firstVersion)}`, [buildBytesAnswer(404, null)]);
    const { client } = openSpecReading(null);

    const flat = getSpecError(await client.packages.getPackageDocument({ name: flatName }));
    getSpecValue(await client.packages.getPackageDocument({ name: publicName }));
    const tarball = getSpecError(await client.fetchTarball({ name: publicName, version: firstVersion, isCi: false }));

    expect(flat.fix).toBe('Fix not-found.');
    expect(tarball.code).toBe('not-found');
    expect(tarball.fix).not.toContain(PRIVATE_PACKAGE_HINT);
  });
});

describe('a document read twice', () =>
{
  it('is loaded anew by each call, so no run judges by an older answer', async () =>
  {
    serveSpecPackage(flatName);
    const { client } = openSpecReading(null);
    getSpecValue(await client.packages.getPackageDocument({ name: flatName }));
    fakeRegistry.answerRoute(buildSpecDocumentRoute(flatName), [buildSpecErrorAnswer('not-found')]);

    expect(getSpecError(await client.packages.getPackageDocument({ name: flatName })).code).toBe('not-found');
  });
});
