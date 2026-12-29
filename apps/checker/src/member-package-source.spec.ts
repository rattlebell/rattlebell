import type { FakeRegistry, FakeRegistryAnswer } from '@rattlebell/contract/client.fixtures';
import type { PackageName } from '@rattlebell/contract/names';

import type { PackageSource } from './package-source.ts';

import { mkdtempDisposable } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';

import { packageArchiveRules } from '@rattlebell/archive/rules';
import { spoolVerifiedArchive } from '@rattlebell/archive/unpack';
import { createRegistryClient } from '@rattlebell/contract/client';
import {
  buildBytesAnswer,
  buildJsonAnswer,
  createFakeRegistry,
  UNREACHABLE_ANSWER,
} from '@rattlebell/contract/client.fixtures';
import { packageNameSchema, scopeSchema } from '@rattlebell/contract/names';
import { buildTarballKey } from '@rattlebell/contract/registry-layout';
import { describe, expect, it } from 'vitest';

import {
  buildParserPackages,
  buildSpecPackageDocument,
  checkIdentity,
  parserName,
  parserVersion,
  textName,
} from './checked-packages.fixtures.ts';
import { createMemberPackageSource } from './member-package-source.ts';
import { SPEC_READ_TOKEN, SPEC_SIGNATURE } from './private-check.fixtures.ts';
import { createRoutePackageSource } from './route-package-source.ts';
import { compilerKey, runningCheck } from './run-platform-check.fixtures.ts';

const REGISTRY_URL = 'https://registry.example.com';
const DOWNLOAD_ADDRESS = 'https://storage.example.com/signed/parser.tgz';
const SIGNED_URL = `${DOWNLOAD_ADDRESS}?signature=${SPEC_SIGNATURE}`;

const downloadRoute = 'GET /signed/parser.tgz';
const memberDocumentRoute = `GET /api/v1/members/packages/${parserName}/document`;
const memberTarballRoute = `GET /api/v1/members/packages/${parserName}/versions/${parserVersion}/tarball`;
const publicDocumentRoute = `GET /api/v1/packages/${parserName}/document`;
const checkPath = `packages/${parserName}/versions/${parserVersion}/checks/${encodeURIComponent(compilerKey)}`;
const memberCheckRoute = `GET /api/v1/members/${checkPath}`;
const publicCheckRoute = `GET /api/v1/${checkPath}`;

const { parser } = buildParserPackages();
const parserDocument = buildSpecPackageDocument({ ...parser, sizeBytes: parser.tarball.length });
const documentAnswer = buildJsonAnswer(200, parserDocument);
const signedUrlAnswer = buildJsonAnswer(200, {
  url: SIGNED_URL,
  expiresAt: '2026-12-21T09:05:00.000Z',
  integrity: parser.integrity,
});

const buildErrorAnswer = (status: number, code: string): FakeRegistryAnswer =>
{
  return buildJsonAnswer(status, { code: code, message: 'A message.', fix: 'A fix.' });
};

const notFoundAnswer = buildErrorAnswer(404, 'not-found');

type SpecSource = {
  source: PackageSource;
  registry: FakeRegistry;
  bucketKeys: string[];
};

const buildSpecSource = (
  answers: Record<string, FakeRegistryAnswer[]>,
  // Stands before the answers.
  answerFetch: (url: string) => Promise<Response> | null = () => null,
): SpecSource =>
{
  const registry = createFakeRegistry();
  const bucketKeys: string[] = [];

  for (const [route, routeAnswers] of Object.entries(answers))
  {
    registry.answerRoute(route, routeAnswers);
  }

  const fetchFromSpec: typeof fetch = (input, init) =>
  {
    return (typeof input === 'string' ? answerFetch(input) : null) ?? registry.fetch(input, init);
  };
  const publicSource = createRoutePackageSource({
    routes: createRegistryClient({ baseUrl: REGISTRY_URL, fetch: fetchFromSpec, token: null }).packages,
    loadTarball: (name, version) =>
    {
      bucketKeys.push(buildTarballKey(name, version));

      return Promise.resolve({ success: true, value: Readable.from([parser.tarball]) });
    },
  });

  return {
    source: createMemberPackageSource({
      registryUrl: REGISTRY_URL,
      fetch: fetchFromSpec,
      memberAccess: { scope: scopeSchema.parse('acme'), readToken: SPEC_READ_TOKEN },
      publicSource: publicSource,
    }),
    registry: registry,
    bucketKeys: bucketKeys,
  };
};

// The bytes of the tarball of acme__parser, or the reason there are none.
const loadParserTarball = async (source: PackageSource): Promise<Buffer | string> =>
{
  const sourced = await source.loadPackage(parserName);

  if (!sourced.success)
  {
    throw new Error(`The spec got no package: ${sourced.error.code}.`);
  }

  const loaded = await sourced.value.loadTarball(parserVersion);

  return loaded.success ? buffer(loaded.value) : loaded.error;
};

const listRequests = (registry: FakeRegistry): string[] =>
{
  return registry.requests.map((request) => `${request.method} ${request.path}`);
};

describe('createMemberPackageSource', () =>
{
  it('reads a package of the scope through the member routes alone, and its tarball without the token', async () =>
  {
    const { source, registry, bucketKeys } = buildSpecSource({
      [memberDocumentRoute]: [documentAnswer],
      [memberTarballRoute]: [signedUrlAnswer],
      [downloadRoute]: [buildBytesAnswer(200, parser.tarball)],
    });

    expect(await loadParserTarball(source)).toEqual(parser.tarball);
    expect(registry.requests.map((request) => [`GET ${request.path}`, request.authorization])).toEqual([
      [memberDocumentRoute, `Bearer ${SPEC_READ_TOKEN}`],
      [memberTarballRoute, `Bearer ${SPEC_READ_TOKEN}`],
      [downloadRoute, null],
    ]);
    expect(bucketKeys).toEqual([]);
  });

  it('reads a public package of the scope from the public source once the member routes answer not-found', async () =>
  {
    const { source, registry, bucketKeys } = buildSpecSource({
      [memberDocumentRoute]: [notFoundAnswer],
      [publicDocumentRoute]: [documentAnswer],
    });

    expect(await loadParserTarball(source)).toEqual(parser.tarball);
    expect(registry.requests.map((request) => [`GET ${request.path}`, request.authorization])).toEqual([
      [memberDocumentRoute, `Bearer ${SPEC_READ_TOKEN}`],
      [publicDocumentRoute, null],
    ]);
    expect(bucketKeys).toEqual([`tarballs/${parserName}/${parserVersion}.tgz`]);
  });

  it('reads the check from the member routes, and on not-found from the public ones', async () =>
  {
    const runAnswer = buildJsonAnswer(200, runningCheck);
    const ofMembers = buildSpecSource({ [memberCheckRoute]: [runAnswer] });
    const ofEverybody = buildSpecSource({ [memberCheckRoute]: [notFoundAnswer], [publicCheckRoute]: [runAnswer] });

    expect((await ofMembers.source.loadCheckRun(checkIdentity)).success).toBe(true);
    expect(listRequests(ofMembers.registry)).toEqual([memberCheckRoute]);
    expect((await ofEverybody.source.loadCheckRun(checkIdentity)).success).toBe(true);
    expect(listRequests(ofEverybody.registry)).toEqual([memberCheckRoute, publicCheckRoute]);
  });

  it.each<{ title: string; name: PackageName; }>([
    { title: 'a flat name', name: textName },
    { title: 'a name of another scope', name: packageNameSchema.parse('globex__parser') },
    { title: 'a name of a scope that starts the same', name: packageNameSchema.parse('acme_two__parser') },
  ])('never asks the member routes for $title', async ({ name }) =>
  {
    const { source, registry } = buildSpecSource({ [`GET /api/v1/packages/${name}/document`]: [documentAnswer] });

    expect((await source.loadPackage(name)).success).toBe(true);
    expect(registry.requests).toEqual([
      { method: 'GET', path: `/api/v1/packages/${name}/document`, authorization: null },
    ]);
  });

  it.each([
    { code: 'unauthenticated', answer: buildErrorAnswer(401, 'unauthenticated') },
    { code: 'internal', answer: buildErrorAnswer(500, 'internal') },
    { code: 'registry-unreachable', answer: UNREACHABLE_ANSWER },
  ])('asks nobody else where a member route answers $code', async ({ code, answer }) =>
  {
    const { source, registry } = buildSpecSource({
      [memberDocumentRoute]: [answer],
      [memberCheckRoute]: [answer],
      [publicDocumentRoute]: [documentAnswer],
      [publicCheckRoute]: [buildJsonAnswer(200, runningCheck)],
    });

    expect(await source.loadPackage(parserName)).toMatchObject({ success: false, error: { code: code } });
    expect(await source.loadCheckRun(checkIdentity)).toMatchObject({ success: false, error: { code: code } });
    expect(listRequests(registry)).toEqual([memberDocumentRoute, memberCheckRoute]);
  });

  it.each([
    { title: 'the public routes answer it with another owner', answer: { ...parserDocument, owner: 'globex' } },
    { title: 'the public routes do not know it either', answer: null },
  ])('answers not-found for a name of the scope where $title', async ({ answer }) =>
  {
    const { source } = buildSpecSource({
      [memberDocumentRoute]: [notFoundAnswer],
      [publicDocumentRoute]: [answer === null ? notFoundAnswer : buildJsonAnswer(200, answer)],
    });

    expect(await source.loadPackage(parserName)).toMatchObject({ success: false, error: { code: 'not-found' } });
  });

  it('asks for one more URL where the storage refuses the first', async () =>
  {
    const { source, registry } = buildSpecSource({
      [memberDocumentRoute]: [documentAnswer],
      [memberTarballRoute]: [signedUrlAnswer],
      [downloadRoute]: [buildBytesAnswer(403, null), buildBytesAnswer(200, parser.tarball)],
    });

    expect(await loadParserTarball(source)).toEqual(parser.tarball);
    expect(listRequests(registry)).toEqual([
      memberDocumentRoute,
      memberTarballRoute,
      downloadRoute,
      memberTarballRoute,
      downloadRoute,
    ]);
  });

  it.each([
    {
      title: 'a URL refused twice, by its status',
      answers: { [memberTarballRoute]: [signedUrlAnswer], [downloadRoute]: [buildBytesAnswer(403, null)] },
      reason: `the download at ${DOWNLOAD_ADDRESS} was refused with the status 403`,
      requests: [memberTarballRoute, downloadRoute, memberTarballRoute, downloadRoute],
    },
    {
      title: 'a storage that does not answer, which it asks once',
      answers: { [memberTarballRoute]: [signedUrlAnswer], [downloadRoute]: [UNREACHABLE_ANSWER] },
      reason: `the download at ${DOWNLOAD_ADDRESS} got no answer, or one that sends it on to another address`,
      requests: [memberTarballRoute, downloadRoute],
    },
    {
      title: 'a registry that knows no such tarball',
      answers: { [memberTarballRoute]: [notFoundAnswer] },
      reason: 'the registry answered the request for its address with the error not-found',
      requests: [memberTarballRoute],
    },
  ])('names $title, and leaves the bucket alone', async (testCase) =>
  {
    const { source, registry, bucketKeys } = buildSpecSource({
      [memberDocumentRoute]: [documentAnswer],
      ...testCase.answers,
    });

    expect(await loadParserTarball(source)).toBe(testCase.reason);
    expect(listRequests(registry).slice(1)).toEqual(testCase.requests);
    expect(bucketKeys).toEqual([]);
  });

  it('names neither the signature nor the token where the error of a fetch quotes both', async () =>
  {
    const { source } = buildSpecSource(
      { [memberDocumentRoute]: [documentAnswer], [memberTarballRoute]: [signedUrlAnswer] },
      (url) =>
      {
        return url === SIGNED_URL
          ? Promise.reject(new TypeError(`Failed to parse URL from ${url} with Bearer ${SPEC_READ_TOKEN}`))
          : null;
      },
    );
    const reason = await loadParserTarball(source);

    expect(reason).toContain(DOWNLOAD_ADDRESS);
    expect(reason).not.toContain(SPEC_SIGNATURE);
    expect(reason).not.toContain(SPEC_READ_TOKEN);
  });

  it('names no signature where the error of a body that breaks off quotes it', async () =>
  {
    const { source } = buildSpecSource(
      { [memberDocumentRoute]: [documentAnswer], [memberTarballRoute]: [signedUrlAnswer] },
      (url) =>
      {
        const brokenBody = new ReadableStream({
          pull: (controller) =>
          {
            controller.error(new Error(`The connection to ${url} broke.`));
          },
        });

        return url === SIGNED_URL ? Promise.resolve(new Response(brokenBody)) : null;
      },
    );
    const sourced = await source.loadPackage(parserName);
    const loaded = sourced.success ? await sourced.value.loadTarball(parserVersion) : null;

    if (loaded === null || !loaded.success)
    {
      throw new Error('The spec got no stream of the tarball.');
    }

    await using folder = await mkdtempDisposable(join(tmpdir(), 'rattlebell-checker-spec-'));
    const spooled = await spoolVerifiedArchive({
      stream: loaded.value,
      archiveFilePath: join(folder.path, 'parser.tgz'),
      expectedIntegrity: parser.integrity,
      expectedSizeBytes: parser.tarball.length,
      rules: packageArchiveRules,
    });

    expect(spooled).toMatchObject({
      success: false,
      error: { message: 'Reading the archive stream failed: the connection of the download broke off.' },
    });
  });
});
