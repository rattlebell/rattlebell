import { beforeEach, describe, expect, it } from 'vitest';

import type { FakeRegistrySpecContext } from '../testing/command-context.ts';
import type { LockedRegistryVersion } from './locked-packages.ts';

import { fakeRegistry, UNREACHABLE_ANSWER } from '@rattlebell/contract/client.fixtures';
import { buildTarballPath } from '@rattlebell/contract/registry-layout';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { buildFakeRegistrySpecContext } from '../testing/command-context.ts';
import { specOfflineRun } from '../testing/offline-run.ts';
import { buildSpecCrateManifest } from '../testing/project-crates.ts';
import { serveSpecTarball } from '../testing/tarballs.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { downloadMissingTarballs, findMissingTarballTexts } from './package-downloads.ts';
import { createPackageStore } from './store.ts';

// Serves a tarball whose bytes depend on the source, and answers its version as a caller asks for it.
const serveSpecLibrary = (name: string, source: string): LockedRegistryVersion =>
{
  return serveSpecTarball({ manifest: buildSpecCrateManifest({ name: name }), files: { 'src/lib.rt': source } });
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
});
