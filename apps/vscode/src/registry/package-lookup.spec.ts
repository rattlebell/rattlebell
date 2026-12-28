import type { FakeRegistry } from '@rattlebell/contract/client.fixtures';
import type { CompilerPin } from '@rattlebell/contract/compilers';

import { startSpecRegistry } from '@rattlebell/child-process/spec-registry.fixtures';
import { buildJsonAnswer, createFakeRegistry, UNREACHABLE_ANSWER } from '@rattlebell/contract/client.fixtures';
import { SPEC_PIN } from '@rattlebell/contract/compilers.fixtures';
import { createDeadlineFetch } from '@rattlebell/contract/deadline-fetch';
import { buildSpecImportedToolchain } from '@rattlebell/contract/listed-toolchains.fixtures';
import { packageNameSchema } from '@rattlebell/contract/names';
import { buildSpecVersionEntry, specCompiler } from '@rattlebell/contract/package-document.fixtures';
import { packageSearchTextSchema } from '@rattlebell/contract/package-search';
import { projectlessRoot } from '@rattlebell/resolver/version-refusals';
import { describe, expect, it } from 'vitest';

import type { PackageLookup } from '../core/lookup-plan.ts';
import type { RegistryLookups } from './package-lookup.ts';

import { createRegistryLookups } from './package-lookup.ts';

const ORIGIN = 'https://registry.test';
const DOCUMENT_PATH = '/api/v1/packages/acme__http/document';
const LIST_PATH = '/api/v1/toolchain-list';
const SEARCH_PATH = '/api/v1/package-search';
const MINUTE_MS = 60 * 1000;

const documentBody = { name: 'acme__http', owner: 'acme', versions: [buildSpecVersionEntry('1.2.0')] };

const buildLookup = (pin: CompilerPin | null = null): PackageLookup =>
{
  return {
    name: packageNameSchema.parse('acme__http'),
    rules: { kind: 'readable', root: projectlessRoot, pin: pin },
  };
};

type SpecLookups = {
  registry: FakeRegistry;
  lookups: RegistryLookups;
  logLines: string[];
  passTime: (ms: number) => void;
  listPaths: () => string[];
};

const setUpLookups = (params: { registryOrigin?: string | null; isLookupEnabled?: boolean; } = {}): SpecLookups =>
{
  const registry = createFakeRegistry();
  const logLines: string[] = [];
  let now = Date.parse('2026-12-20T12:00:00.000Z');

  registry.answerRoute(`GET ${DOCUMENT_PATH}`, [buildJsonAnswer(200, documentBody)]);
  registry.answerRoute(`GET ${LIST_PATH}`, [
    buildJsonAnswer(200, {
      toolchains: [
        buildSpecImportedToolchain({
          compiler: specCompiler,
          importedAt: '2026-12-19T10:00:00.000Z',
          proofKit: null,
        }),
      ],
    }),
  ]);
  registry.answerRoute(`GET ${SEARCH_PATH}`, [
    buildJsonAnswer(200, { packages: [], similarPackages: [], nextCursor: null }),
  ]);

  return {
    registry: registry,
    lookups: createRegistryLookups({
      registryOrigin: params.registryOrigin === undefined ? ORIGIN : params.registryOrigin,
      isLookupEnabled: params.isLookupEnabled ?? true,
      fetch: registry.fetch,
      readClock: () => new Date(now),
      writeLogLine: (line) =>
      {
        logLines.push(line);
      },
    }),
    logLines: logLines,
    passTime: (ms) =>
    {
      now += ms;
    },
    listPaths: () => registry.requests.map((request) => request.path),
  };
};

const createNetworkLookups = (registryOrigin: string, deadlineMs: number): RegistryLookups =>
{
  return createRegistryLookups({
    registryOrigin: registryOrigin,
    isLookupEnabled: true,
    fetch: createDeadlineFetch(deadlineMs),
    readClock: () => new Date(0),
    writeLogLine: () => undefined,
  });
};

describe('lookUpEntry', () =>
{
  it('answers the document without a token, and asks for no toolchain without a pin', async () =>
  {
    const spec = setUpLookups();

    expect(await spec.lookups.lookUpEntry(buildLookup())).toMatchObject({
      kind: 'answered',
      document: { name: 'acme__http' },
      compiler: null,
    });
    expect(spec.registry.requests).toEqual([{ method: 'GET', path: DOCUMENT_PATH, authorization: null }]);
  });

  it('answers the compiler of the pin', async () =>
  {
    const spec = setUpLookups();

    expect(await spec.lookups.lookUpEntry(buildLookup(SPEC_PIN))).toMatchObject({
      kind: 'answered',
      compiler: specCompiler,
    });
    expect(spec.listPaths()).toEqual([DOCUMENT_PATH, LIST_PATH]);
  });

  it('names a pin the registry does not list', async () =>
  {
    const spec = setUpLookups();

    spec.registry.answerRoute(`GET ${LIST_PATH}`, [buildJsonAnswer(200, { toolchains: [] })]);

    expect(await spec.lookups.lookUpEntry(buildLookup(SPEC_PIN))).toEqual({
      kind: 'compiler-not-listed',
      pin: SPEC_PIN,
    });
  });

  it('shares one request between two questions at the same time', async () =>
  {
    const spec = setUpLookups();

    await Promise.all([
      spec.lookups.lookUpEntry(buildLookup(SPEC_PIN)),
      spec.lookups.lookUpEntry(buildLookup(SPEC_PIN)),
    ]);

    expect(spec.listPaths()).toEqual([DOCUMENT_PATH, LIST_PATH]);
  });

  it('keeps an answer for 5 minutes', async () =>
  {
    const spec = setUpLookups();

    await spec.lookups.lookUpEntry(buildLookup());
    spec.passTime(5 * MINUTE_MS - 1);
    await spec.lookups.lookUpEntry(buildLookup());

    expect(spec.registry.requests).toHaveLength(1);

    spec.passTime(1);
    await spec.lookups.lookUpEntry(buildLookup());

    expect(spec.registry.requests).toHaveLength(2);
  });

  it('keeps a failure for 30 seconds and logs it once', async () =>
  {
    const spec = setUpLookups();

    spec.registry.answerRoute(`GET ${DOCUMENT_PATH}`, [UNREACHABLE_ANSWER, buildJsonAnswer(200, documentBody)]);

    expect(await spec.lookups.lookUpEntry(buildLookup())).toMatchObject({
      kind: 'registry-failed',
      error: { code: 'registry-unreachable' },
    });

    spec.passTime(30 * 1000 - 1);

    expect(await spec.lookups.lookUpEntry(buildLookup())).toMatchObject({ kind: 'registry-failed' });
    expect(spec.logLines).toEqual([
      `registry-unreachable: The registry did not answer at ${ORIGIN}${DOCUMENT_PATH}.`,
    ]);

    spec.passTime(1);

    expect(await spec.lookups.lookUpEntry(buildLookup())).toMatchObject({ kind: 'answered' });
    expect(spec.logLines).toHaveLength(1);
  });

  it('logs a message of the registry as one line', async () =>
  {
    const spec = setUpLookups();

    spec.registry.answerRoute(`GET ${DOCUMENT_PATH}`, [
      buildJsonAnswer(404, { code: 'not-found', message: 'No\nsuch\u202E package.', fix: 'Look elsewhere.' }),
    ]);

    await spec.lookups.lookUpEntry(buildLookup());

    expect(spec.logLines).toEqual(['not-found: No such package.']);
  });

  it.each([
    { title: 'the lookups are off', settings: { isLookupEnabled: false }, kind: 'lookups-off' },
    { title: 'the address is no registry', settings: { registryOrigin: null }, kind: 'no-registry' },
  ])('asks nothing while $title', async ({ settings, kind }) =>
  {
    const spec = setUpLookups(settings);

    expect(await spec.lookups.lookUpEntry(buildLookup(SPEC_PIN))).toEqual({ kind: kind });
    expect(await spec.lookups.searchNames(packageSearchTextSchema.parse('ht'))).toBeNull();
    expect(spec.registry.requests).toEqual([]);
  });

  it('follows no redirect, so no name reaches another host', async () =>
  {
    const otherHost = await startSpecRegistry({});
    const registry = await startSpecRegistry({
      [DOCUMENT_PATH]: (_, response) =>
      {
        response.writeHead(302, { location: `${otherHost.url}${DOCUMENT_PATH}` });
        response.end();
      },
    });
    const lookups = createNetworkLookups(registry.url, 10_000);

    expect(await lookups.lookUpEntry(buildLookup())).toMatchObject({
      kind: 'registry-failed',
      error: { code: 'registry-unreachable' },
    });
    expect(registry.requests).toEqual([{ path: DOCUMENT_PATH, authorization: null }]);
    expect(otherHost.requests).toEqual([]);
  });

  it('gives up a document that stalls in its body until the deadline', async () =>
  {
    const registry = await startSpecRegistry({
      [DOCUMENT_PATH]: (_, response) =>
      {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.write('{"name":');
      },
    });
    const lookups = createNetworkLookups(registry.url, 300);

    expect(await lookups.lookUpEntry(buildLookup())).toMatchObject({
      kind: 'registry-failed',
      error: { code: 'registry-unreachable' },
    });
  });
});

describe('searchNames', () =>
{
  it('answers the listings and keeps them', async () =>
  {
    const spec = setUpLookups();
    const text = packageSearchTextSchema.parse('ht');

    expect(await spec.lookups.searchNames(text)).toEqual([]);
    await spec.lookups.searchNames(text);

    expect(spec.listPaths()).toEqual([SEARCH_PATH]);
  });

  it('answers null where the registry fails', async () =>
  {
    const spec = setUpLookups();

    spec.registry.answerRoute(`GET ${SEARCH_PATH}`, [UNREACHABLE_ANSWER]);

    expect(await spec.lookups.searchNames(packageSearchTextSchema.parse('ht'))).toBeNull();
    expect(spec.logLines).toHaveLength(1);
  });
});
