import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { BellError } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';

import { buildJsonAnswer, fakeRegistry, UNREACHABLE_ANSWER } from '@rattlebell/contract/client.fixtures';
import { packageNameSchema } from '@rattlebell/contract/names';
import { buildSpecProgramCheck, buildSpecServedProgram } from '@rattlebell/contract/package-document.fixtures';
import { versionSchema } from '@rattlebell/contract/versions';

import type { CommandEvent } from '../command.ts';
import type { ReadingToken } from '../private-packages/reading-token.ts';
import type { RegistryAccess } from './registry-access.ts';

import { createRegistryReading } from '../private-packages/registry-reading.ts';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { listSpecNoticeTexts, SPEC_LOGIN_CALL, SPEC_REGISTRY_URL } from '../testing/command-context.ts';
import { specListedRelease } from '../testing/compiler-release.ts';
import { buildSpecAgedPackageDocument } from '../testing/package-documents.ts';
import { loadPermissionBits } from '../testing/permission-bits.ts';
import {
  findSpecSecretPaths,
  serveSpecMemberScopes,
  serveSpecPrivateReleases,
  signSpecProgram,
  SPEC_LOGIN_TOKEN,
} from '../testing/private-packages.ts';
import { buildSpecDocumentRoute, SPEC_TOOLCHAIN_LIST_ROUTE } from '../testing/served-answers.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { saveJsonFile } from './json-file.ts';
import { openRegistryAccess } from './registry-access.ts';
import { buildRepeatingFetch } from './registry-fetch.ts';
import { createRegistryRecords } from './registry-records.ts';

// A full disk, which no spec makes.
vi.mock('./json-file.ts', { spy: true });

const LOADED_AT = new Date('2026-12-20T14:03:00.000Z');
const LATER_LOADED_AT = new Date('2026-12-24T09:00:00.000Z');
const NOW = new Date('2026-12-28T12:00:00.000Z');

const geometry = packageNameSchema.parse('geometry');
const strings = packageNameSchema.parse('strings');

const toolchainList = { toolchains: [specListedRelease] };

const notFoundError: BellError = {
  code: 'not-found',
  message: 'There is no such package.',
  fix: 'Check the name.',
};

const buildSpecDocument = (name: PackageName) =>
{
  return buildSpecAgedPackageDocument({ name: name, now: NOW, versions: [{ version: '1.2.0' }] });
};

type SpecAccess = {
  access: RegistryAccess;
  events: CommandEvent[];
};

const openSpecAccess = (params: {
  storeFolderPath: string;
  isOffline: boolean;
  now?: () => Date;
  fetch?: typeof fetch;
  readingToken?: ReadingToken;
}): SpecAccess =>
{
  const events: CommandEvent[] = [];
  const access = openRegistryAccess({
    registryUrl: SPEC_REGISTRY_URL,
    registryReading: createRegistryReading({
      registryUrl: SPEC_REGISTRY_URL,
      token: null,
      readingToken: params.readingToken ?? null,
      loginCall: SPEC_LOGIN_CALL,
      buildRepeatingFetch: buildRepeatingFetch,
      reportNotice: () => undefined,
    }),
    fetch: params.fetch ?? fakeRegistry.fetch,
    now: params.now ?? (() => NOW),
    report: (event) =>
    {
      events.push(event);
    },
    storeFolderPath: params.storeFolderPath,
    isOffline: params.isOffline,
  });

  return { access: access, events: events };
};

// Loads the document as a run online at the given time does.
const loadOnlineAt = async (params: {
  storeFolderPath: string;
  name: PackageName;
  loadedAt: Date;
}): Promise<void> =>
{
  fakeRegistry.answerRoute(buildSpecDocumentRoute(params.name), [
    buildJsonAnswer(200, buildSpecDocument(params.name)),
  ]);

  const { access } = openSpecAccess({
    storeFolderPath: params.storeFolderPath,
    isOffline: false,
    now: () => params.loadedAt,
  });

  getSpecValue(await access.registry.packages.getPackageDocument({ name: params.name }));
};

beforeEach(() =>
{
  fakeRegistry.reset();
});

describe('openRegistryAccess with the network', () =>
{
  it('never answers from the store where the network fails', async () =>
  {
    const storeFolderPath = await createTemporaryFolder();
    await loadOnlineAt({ storeFolderPath: storeFolderPath, name: geometry, loadedAt: LOADED_AT });
    fakeRegistry.answerRoute(SPEC_TOOLCHAIN_LIST_ROUTE, [buildJsonAnswer(200, toolchainList), UNREACHABLE_ANSWER]);
    fakeRegistry.answerRoute(buildSpecDocumentRoute(geometry), [UNREACHABLE_ANSWER]);

    const { access } = openSpecAccess({ storeFolderPath: storeFolderPath, isOffline: false });
    getSpecValue(await access.registry.toolchains.getToolchainList({}));

    const document = await access.registry.packages.getPackageDocument({ name: geometry });
    const list = await access.registry.toolchains.getToolchainList({});

    expect(getSpecError(document).code).toBe('registry-unreachable');
    expect(getSpecError(list).code).toBe('registry-unreachable');
    expect(access.offline).toBeNull();
  });

  it('saves an answer with the time from before its request', async () =>
  {
    const storeFolderPath = await createTemporaryFolder();
    fakeRegistry.answerRoute(buildSpecDocumentRoute(geometry), [buildJsonAnswer(200, buildSpecDocument(geometry))]);
    let clock = LOADED_AT;

    const { access } = openSpecAccess({
      storeFolderPath: storeFolderPath,
      isOffline: false,
      now: () => clock,
      fetch: (input, init) =>
      {
        clock = NOW;

        return fakeRegistry.fetch(input, init);
      },
    });
    getSpecValue(await access.registry.packages.getPackageDocument({ name: geometry }));

    const records = createRegistryRecords({ storeFolderPath: storeFolderPath, registryUrl: SPEC_REGISTRY_URL });

    expect(getSpecValue(await records.getPackageDocumentAnswers(geometry).load())).toEqual({
      loadedAt: LOADED_AT,
      answer: { success: true, value: buildSpecDocument(geometry) },
    });
  });

  it.each([
    { title: 'an unreachable registry', answer: UNREACHABLE_ANSWER },
    { title: 'a refusal', answer: buildJsonAnswer(429, { code: 'rate-limited', message: 'Slow.', fix: 'Wait.' }) },
    { title: 'a broken answer', answer: buildJsonAnswer(200, {}) },
  ])('keeps the record as it stands for $title', async ({ answer }) =>
  {
    const storeFolderPath = await createTemporaryFolder();
    await loadOnlineAt({ storeFolderPath: storeFolderPath, name: geometry, loadedAt: LOADED_AT });
    fakeRegistry.answerRoute(buildSpecDocumentRoute(geometry), [answer]);

    const online = openSpecAccess({ storeFolderPath: storeFolderPath, isOffline: false });
    const offline = openSpecAccess({ storeFolderPath: storeFolderPath, isOffline: true });

    expect((await online.access.registry.packages.getPackageDocument({ name: geometry })).success).toBe(false);
    expect(getSpecValue(await offline.access.registry.packages.getPackageDocument({ name: geometry }))).toEqual(
      buildSpecDocument(geometry),
    );
    expect(offline.access.offline?.getOldestLoadTime()).toEqual(LOADED_AT);
  });

  it('answers although it cannot save, and tells once a run that older records are left', async () =>
  {
    const storeFolderPath = await createTemporaryFolder();
    const packagesPath = join(storeFolderPath, '.registry', encodeURIComponent(SPEC_REGISTRY_URL), 'packages');
    const { access, events } = openSpecAccess({ storeFolderPath: storeFolderPath, isOffline: false });

    expect(access.findRecordFault()).toBeNull();

    for (const name of [geometry, strings])
    {
      // No deletion of a file takes a folder.
      await mkdir(join(packagesPath, name, `${LOADED_AT.getTime()}.json`), { recursive: true });
      vi.mocked(saveJsonFile).mockResolvedValueOnce({
        success: false,
        error: { code: 'file-system-failed', message: `No room for ${name}.`, fix: 'Free some space.' },
      });
      fakeRegistry.answerRoute(buildSpecDocumentRoute(name), [buildJsonAnswer(200, buildSpecDocument(name))]);

      expect(getSpecValue(await access.registry.packages.getPackageDocument({ name: name }))).toEqual(
        buildSpecDocument(name),
      );
    }

    expect(listSpecNoticeTexts(events)).toEqual([
      'A later run with --offline would take an older answer than the one the registry gives now. No room for geometry.',
    ]);
    expect(access.findRecordFault()?.message).toBe('No room for geometry.');
  });

  it('shows no notice where no older record is left, and still answers the fault', async () =>
  {
    const storeFolderPath = join(await createTemporaryFolder(), 'store');
    await writeFile(storeFolderPath, '');
    fakeRegistry.answerRoute(buildSpecDocumentRoute(geometry), [buildJsonAnswer(200, buildSpecDocument(geometry))]);

    const { access, events } = openSpecAccess({ storeFolderPath: storeFolderPath, isOffline: false });
    getSpecValue(await access.registry.packages.getPackageDocument({ name: geometry }));

    expect(events).toEqual([]);
    expect(access.findRecordFault()?.code).toBe('file-system-failed');
  });
});

describe('openRegistryAccess for a scoped package', () =>
{
  const secret = packageNameSchema.parse('acme__secret');
  const login: ReadingToken = { origin: 'login', secret: SPEC_LOGIN_TOKEN };

  // The folder of a store that other users may read.
  const createOpenStore = async (): Promise<string> =>
  {
    const storeFolderPath = await createTemporaryFolder();
    await chmod(storeFolderPath, 0o755);

    return storeFolderPath;
  };

  it.skipIf(process.platform === 'win32').each([
    { title: 'closes the store for the document of a private one', isPrivate: true, mode: 0o700 },
    { title: 'leaves the store open for that of a public one', isPrivate: false, mode: 0o755 },
  ])('$title', async ({ isPrivate, mode }) =>
  {
    const storeFolderPath = await createOpenStore();
    serveSpecMemberScopes(isPrivate ? ['acme'] : []);
    serveSpecPrivateReleases(secret, [{ version: '1.0.0' }]);
    fakeRegistry.answerRoute(buildSpecDocumentRoute(secret), [buildJsonAnswer(200, buildSpecDocument(secret))]);
    const { registry } = openSpecAccess({ storeFolderPath: storeFolderPath, isOffline: false, readingToken: login })
      .access;

    getSpecValue(await registry.packages.getPackageDocument({ name: secret }));

    expect(await loadPermissionBits(storeFolderPath)).toBe(mode);
  });

  it('saves the document of a private one without a signature, and answers it offline without a login', async () =>
  {
    const storeFolderPath = await createOpenStore();
    serveSpecMemberScopes(['acme']);
    const programCheck = buildSpecProgramCheck([{
      dependencies: {},
      programs: [signSpecProgram(buildSpecServedProgram({ name: 'serve' }))],
    }]);
    serveSpecPrivateReleases(secret, [{ version: '1.0.0', platform: [programCheck] }]);
    const online = openSpecAccess({ storeFolderPath: storeFolderPath, isOffline: false, readingToken: login }).access;
    const document = getSpecValue(await online.registry.packages.getPackageDocument({ name: secret }));
    fakeRegistry.reset();

    const offline = openSpecAccess({ storeFolderPath: storeFolderPath, isOffline: true }).access;

    expect(getSpecValue(await offline.registry.packages.getPackageDocument({ name: secret }))).toEqual(document);
    expect(await findSpecSecretPaths(storeFolderPath)).toEqual([]);
    expect(fakeRegistry.requests).toEqual([]);
  });

  it('sends no request offline over the reading of a run online', async () =>
  {
    const storeFolderPath = await createOpenStore();
    const reading = createRegistryReading({
      registryUrl: SPEC_REGISTRY_URL,
      token: SPEC_LOGIN_TOKEN,
      readingToken: login,
      loginCall: SPEC_LOGIN_CALL,
      buildRepeatingFetch: buildRepeatingFetch,
      reportNotice: () => undefined,
    });
    const openAccess = (isOffline: boolean): RegistryAccess =>
    {
      return openRegistryAccess({
        registryUrl: SPEC_REGISTRY_URL,
        registryReading: reading,
        fetch: fakeRegistry.fetch,
        now: () => NOW,
        report: () => undefined,
        storeFolderPath: storeFolderPath,
        isOffline: isOffline,
      });
    };
    serveSpecMemberScopes(['acme']);

    expect(getSpecError(await openAccess(true).registry.members.listMemberScopes({})).code).toBe('network-required');
    expect(fakeRegistry.requests).toEqual([]);
    expect(getSpecValue(await openAccess(false).registry.members.listMemberScopes({})).scopes).toHaveLength(1);
  });
});

describe('openRegistryAccess offline', () =>
{
  it('answers what a run online saved, a not-found too, and sends no request', async () =>
  {
    const storeFolderPath = await createTemporaryFolder();
    await loadOnlineAt({ storeFolderPath: storeFolderPath, name: geometry, loadedAt: LOADED_AT });
    fakeRegistry.answerRoute(buildSpecDocumentRoute(strings), [buildJsonAnswer(404, notFoundError)]);
    fakeRegistry.answerRoute(SPEC_TOOLCHAIN_LIST_ROUTE, [buildJsonAnswer(200, toolchainList)]);

    const online = openSpecAccess({ storeFolderPath: storeFolderPath, isOffline: false });
    await online.access.registry.packages.getPackageDocument({ name: strings });
    await online.access.registry.toolchains.getToolchainList({});
    fakeRegistry.reset();

    const { registry } = openSpecAccess({ storeFolderPath: storeFolderPath, isOffline: true }).access;

    expect(getSpecValue(await registry.packages.getPackageDocument({ name: geometry }))).toEqual(
      buildSpecDocument(geometry),
    );
    expect(getSpecError(await registry.packages.getPackageDocument({ name: strings }))).toEqual(notFoundError);
    expect(getSpecValue(await registry.toolchains.getToolchainList({}))).toEqual(toolchainList);
    expect(fakeRegistry.requests).toEqual([]);
  });

  it('names what the store does not hold', async () =>
  {
    const { registry, offline } = openSpecAccess({
      storeFolderPath: await createTemporaryFolder(),
      isOffline: true,
    }).access;

    expect(getSpecError(await registry.packages.getPackageDocument({ name: geometry }))).toMatchObject({
      code: 'not-stored',
      message: expect.stringContaining('the document of geometry') as unknown,
    });
    expect(getSpecError(await registry.toolchains.getToolchainList({}))).toMatchObject({
      code: 'not-stored',
      message: expect.stringContaining('the list of the toolchains') as unknown,
    });
    expect(offline?.getOldestLoadTime()).toBeNull();
    expect(fakeRegistry.requests).toEqual([]);
  });

  it('refuses every other call with network-required, downloads too, and sends no request', async () =>
  {
    const { registry, fetch: refusingFetch } = openSpecAccess({
      storeFolderPath: await createTemporaryFolder(),
      isOffline: true,
    }).access;
    const { compiler, archives } = specListedRelease;

    const answers = await Promise.all([
      registry.auth.getAccount({}),
      registry.packages.searchPackages({ query: 'http' }),
      registry.fetchTarball({ name: geometry, version: versionSchema.parse('1.2.0'), isCi: false }),
      registry.fetchToolchainArchive({ target: 'x86_64-linux', rattle: compiler.commit }),
      registry.fetchCompilerArchive({ compiler: compiler, kind: 'build', integrity: archives.build.integrity }),
    ]);

    expect(answers.map((answer) => answer.success ? null : answer.error.code)).toEqual(
      answers.map(() => 'network-required'),
    );
    expect((await refusingFetch('https://bucket.test/upload', { method: 'PUT' })).ok).toBe(false);
    expect(fakeRegistry.requests).toEqual([]);
  });

  it('answers the time of the oldest answer it took, and of no other', async () =>
  {
    const storeFolderPath = await createTemporaryFolder();
    await loadOnlineAt({ storeFolderPath: storeFolderPath, name: geometry, loadedAt: LOADED_AT });
    await loadOnlineAt({ storeFolderPath: storeFolderPath, name: strings, loadedAt: LATER_LOADED_AT });

    const { registry, offline } = openSpecAccess({ storeFolderPath: storeFolderPath, isOffline: true }).access;

    expect(offline?.getOldestLoadTime()).toBeNull();

    await registry.packages.getPackageDocument({ name: strings });

    expect(offline?.getOldestLoadTime()).toEqual(LATER_LOADED_AT);

    await registry.packages.getPackageDocument({ name: geometry });
    await registry.packages.getPackageDocument({ name: strings });

    expect(offline?.getOldestLoadTime()).toEqual(LOADED_AT);
  });
});
