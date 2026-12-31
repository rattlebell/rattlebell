import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { beforeEach, describe, expect, it } from 'vitest';

import type { FakeRegistrySpecContext } from '../testing/command-context.ts';
import type { LockedRegistryVersion } from './locked-packages.ts';

import { buildBytesAnswer, fakeRegistry, UNREACHABLE_ANSWER } from '@rattlebell/contract/client.fixtures';
import { buildCiTarballPath, buildTarballPath } from '@rattlebell/contract/registry-layout';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { buildFakeRegistrySpecContext } from '../testing/command-context.ts';
import { specOfflineRun } from '../testing/offline-run.ts';
import {
  buildSpecStoredTarballPath,
  listSpecPublicRequests,
  listSpecRequestedPaths,
  serveSpecMemberScopes,
  serveSpecPrivateReleases,
  SPEC_LOGIN_TOKEN,
} from '../testing/private-packages.ts';
import { buildSpecReleaseTarball, serveSpecTarball } from '../testing/tarballs.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { downloadMissingTarballs, findMissingTarballTexts } from './package-downloads.ts';
import { createPackageStore } from './store.ts';

// Serves a tarball whose bytes depend on the source, and answers its version as a caller asks for it.
const serveSpecLibrary = (name: string, source: string): LockedRegistryVersion =>
{
  return serveSpecTarball(buildSpecReleaseTarball(name, { version: '1.0.0', files: { 'src/lib.rt': source } }));
};

const createSpecRun = async (): Promise<FakeRegistrySpecContext> =>
{
  return buildFakeRegistrySpecContext({ store: createPackageStore(await createTemporaryFolder()) });
};

describe('findMissingTarballTexts', () =>
{
  it('names the versions the store lacks alone, in their order', async () =>
  {
    fakeRegistry.reset();
    const { context } = await createSpecRun();
    const json = serveSpecLibrary('json', 'pub fn read() {}\n');
    const http = serveSpecLibrary('acme__http', 'pub fn get() {}\n');
    const yaml = serveSpecLibrary('yaml', 'pub fn load() {}\n');
    getSpecValue(await downloadMissingTarballs({ context: context, versions: [json] }));

    expect(await findMissingTarballTexts(context.store, [yaml, json, http])).toEqual([
      'the tarball of yaml@1.0.0',
      'the tarball of @acme/http@1.0.0',
    ]);
    expect(await findMissingTarballTexts(context.store, [json])).toEqual([]);
  });
});

describe('downloadMissingTarballs', () =>
{
  beforeEach(() =>
  {
    fakeRegistry.reset();
  });

  it('downloads the versions the store lacks alone, and counts them', async () =>
  {
    const { context, reportedEvents } = await createSpecRun();
    const json = serveSpecLibrary('json', 'pub fn read() {}\n');
    const http = serveSpecLibrary('http', 'pub fn get() {}\n');
    getSpecValue(await downloadMissingTarballs({ context: context, versions: [json] }));
    fakeRegistry.requests.splice(0);
    reportedEvents.splice(0);

    expect(await downloadMissingTarballs({ context: context, versions: [json, http] })).toEqual({
      success: true,
      value: [http],
    });
    expect(await context.store.has(http)).toBe(true);
    expect(fakeRegistry.requests.map((request) => request.path)).toEqual([buildTarballPath(http.name, http.version)]);
    expect(reportedEvents).toEqual([
      { kind: 'activity', label: 'Downloading', progress: { done: 0, total: 1 } },
      { kind: 'activity', label: 'Downloading', progress: { done: 1, total: 1 } },
    ]);
  });

  it('sends no request and reports nothing where the store holds every version', async () =>
  {
    const { context, reportedEvents } = await createSpecRun();
    const json = serveSpecLibrary('json', 'pub fn read() {}\n');
    getSpecValue(await downloadMissingTarballs({ context: context, versions: [json] }));
    fakeRegistry.requests.splice(0);
    reportedEvents.splice(0);

    expect(getSpecValue(await downloadMissingTarballs({ context: context, versions: [json] }))).toEqual([]);
    expect(fakeRegistry.requests).toEqual([]);
    expect(reportedEvents).toEqual([]);
  });

  it('downloads a version again that the store holds under another integrity', async () =>
  {
    const { context } = await createSpecRun();
    const held = serveSpecLibrary('json', 'pub fn read() {}\n');
    getSpecValue(await downloadMissingTarballs({ context: context, versions: [held] }));
    const asked = serveSpecLibrary('json', 'pub fn write() {}\n');

    expect(getSpecValue(await downloadMissingTarballs({ context: context, versions: [asked] }))).toEqual([asked]);
    expect(await context.store.has(asked)).toBe(true);
  });

  it('names each version the store lacks in one error offline, and sends no request', async () =>
  {
    const { context, reportedEvents } = await createSpecRun();
    const offlineContext = { ...context, offline: specOfflineRun };
    const json = serveSpecLibrary('json', 'pub fn read() {}\n');
    const http = serveSpecLibrary('http', 'pub fn get() {}\n');
    const yaml = serveSpecLibrary('yaml', 'pub fn load() {}\n');
    getSpecValue(await downloadMissingTarballs({ context: context, versions: [json] }));
    fakeRegistry.requests.splice(0);
    reportedEvents.splice(0);

    const error = getSpecError(
      await downloadMissingTarballs({ context: offlineContext, versions: [json, http, yaml] }),
    );

    expect(error.code).toBe('not-stored');
    expect(error.message).toContain('does not hold the tarball of http@1.0.0 and the tarball of yaml@1.0.0.');
    expect(getSpecValue(await downloadMissingTarballs({ context: offlineContext, versions: [json] }))).toEqual([]);
    expect(fakeRegistry.requests).toEqual([]);
    expect(reportedEvents).toEqual([]);
  });

  it('answers the failure of a download', async () =>
  {
    const { context } = await createSpecRun();
    const json = serveSpecLibrary('json', 'pub fn read() {}\n');
    fakeRegistry.answerRoute(`GET ${buildTarballPath(json.name, json.version)}`, [UNREACHABLE_ANSWER]);

    expect(getSpecError(await downloadMissingTarballs({ context: context, versions: [json] })).code)
      .toBe('registry-unreachable');
    expect(await context.store.has(json)).toBe(false);
  });

  describe('with the variable CI', () =>
  {
    const tarball = buildSpecReleaseTarball('json', { version: '1.0.0' });
    const { version } = tarball;
    const path = buildTarballPath(version.name, version.version);
    const ciPath = buildCiTarballPath(version.name, version.version);
    const servedAnswer = buildBytesAnswer(200, tarball.bytes);
    const webPageAnswer = buildBytesAnswer(200, new TextEncoder().encode('<!doctype html>'));

    it.each([
      { title: 'the path without CI alone where it is false', ci: 'false', ciAnswer: servedAnswer, paths: [path] },
      { title: 'the path of CI alone', ci: 'true', ciAnswer: servedAnswer, paths: [ciPath] },
      { title: 'both after a 403', ci: 'true', ciAnswer: buildBytesAnswer(403, null), paths: [ciPath, path] },
      { title: 'both after a 404', ci: 'true', ciAnswer: buildBytesAnswer(404, null), paths: [ciPath, path] },
      { title: 'both after no answer', ci: 'true', ciAnswer: UNREACHABLE_ANSWER, paths: [ciPath, path] },
      { title: 'both after a web page', ci: 'true', ciAnswer: webPageAnswer, paths: [ciPath, path] },
    ])('asks for a tarball at $title', async (testCase) =>
    {
      const { context } = await createSpecRun();
      const ciContext = { ...context, env: { CI: testCase.ci } };
      serveSpecTarball(tarball);
      fakeRegistry.answerRoute(`GET ${ciPath}`, [testCase.ciAnswer]);

      expect(getSpecValue(await downloadMissingTarballs({ context: ciContext, versions: [version] })))
        .toEqual([version]);
      expect(await context.store.has(version)).toBe(true);
      expect(fakeRegistry.requests.map((request) => request.path)).toEqual(testCase.paths);
    });

    it('answers the same error as without it where both paths fail', async () =>
    {
      const { context } = await createSpecRun();
      const ciContext = { ...context, env: { CI: 'true' } };
      fakeRegistry.answerRoute(`GET ${ciPath}`, [buildBytesAnswer(403, null)]);
      fakeRegistry.answerRoute(`GET ${path}`, [buildBytesAnswer(404, null)]);

      const error = getSpecError(await downloadMissingTarballs({ context: ciContext, versions: [version] }));

      expect(error).toEqual(getSpecError(await downloadMissingTarballs({ context: context, versions: [version] })));
      expect(error.message).toContain(path);
    });

    it('asks for a tarball once where the store cannot take it', async () =>
    {
      const storeFilePath = join(await createTemporaryFolder(), 'store');
      await writeFile(storeFilePath, '');
      const { context } = buildFakeRegistrySpecContext({
        store: createPackageStore(storeFilePath),
        env: { CI: 'true' },
      });
      serveSpecTarball(tarball);
      fakeRegistry.answerRoute(`GET ${ciPath}`, [servedAnswer]);

      expect(getSpecError(await downloadMissingTarballs({ context: context, versions: [version] })).code)
        .toBe('file-system-failed');
      expect(fakeRegistry.requests.map((request) => request.path)).toEqual([ciPath]);
    });

    it('starts no second download of a private package, whose first one carries no mark', async () =>
    {
      serveSpecMemberScopes(['acme']);
      const [secret] = serveSpecPrivateReleases('acme__secret', [{ version: '1.0.0' }]);
      const storedPath = buildSpecStoredTarballPath('acme__secret', '1.0.0');
      fakeRegistry.answerRoute(`GET ${storedPath}`, [webPageAnswer]);
      const { context } = buildFakeRegistrySpecContext({
        store: createPackageStore(await createTemporaryFolder()),
        env: { CI: 'true' },
        token: SPEC_LOGIN_TOKEN,
      });

      const downloaded = await downloadMissingTarballs({
        context: context,
        versions: secret === undefined ? [] : [secret],
      });

      expect(downloaded.success).toBe(false);
      expect(listSpecRequestedPaths().filter((requested) => requested === storedPath)).toHaveLength(1);
      expect(listSpecPublicRequests('acme__secret')).toEqual([]);
    });
  });
});
