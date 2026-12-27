import { beforeEach, describe, expect, it } from 'vitest';

import type { FakeRegistrySpecContext } from '../testing/command-context.ts';
import type { LockedRegistryVersion } from './locked-packages.ts';

import { buildGzipArchive } from '@rattlebell/archive/archive.fixtures';
import { computeIntegrity } from '@rattlebell/archive/integrity';
import { buildBytesAnswer, fakeRegistry, UNREACHABLE_ANSWER } from '@rattlebell/contract/client.fixtures';
import { buildTarballPath } from '@rattlebell/contract/registry-layout';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { buildFakeRegistrySpecContext } from '../testing/command-context.ts';
import { toSpecName, toSpecVersion } from '../testing/dependency-commands.ts';
import { buildSpecCrateManifest } from '../testing/project-crates.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { downloadMissingTarballs } from './package-downloads.ts';
import { createPackageStore } from './store.ts';

// Serves a tarball whose bytes depend on the source, and answers its version as a caller asks for it.
const serveSpecVersion = (name: string, source: string): LockedRegistryVersion =>
{
  const archiveBytes = buildGzipArchive([
    {
      path: 'rattlebell.json',
      type: 'File',
      mode: 0o644,
      body: JSON.stringify(buildSpecCrateManifest({ name: name, version: '1.0.0' })),
    },
    { path: 'src/lib.rt', type: 'File', mode: 0o644, body: source },
  ]);
  const version = { name: toSpecName(name), version: toSpecVersion('1.0.0') };

  fakeRegistry.answerRoute(`GET ${buildTarballPath(version.name, version.version)}`, [
    buildBytesAnswer(200, archiveBytes),
  ]);

  return { ...version, integrity: computeIntegrity(archiveBytes) };
};

const createSpecRun = async (): Promise<FakeRegistrySpecContext> =>
{
  return buildFakeRegistrySpecContext({ store: createPackageStore(await createTemporaryFolder()) });
};

describe('downloadMissingTarballs', () =>
{
  beforeEach(() =>
  {
    fakeRegistry.reset();
  });

  it('downloads the versions the store lacks alone, and counts them', async () =>
  {
    const { context, reportedEvents } = await createSpecRun();
    const json = serveSpecVersion('json', 'pub fn read() {}\n');
    const http = serveSpecVersion('http', 'pub fn get() {}\n');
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
    const json = serveSpecVersion('json', 'pub fn read() {}\n');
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
    const held = serveSpecVersion('json', 'pub fn read() {}\n');
    getSpecValue(await downloadMissingTarballs({ context: context, versions: [held] }));
    const asked = serveSpecVersion('json', 'pub fn write() {}\n');

    expect(getSpecValue(await downloadMissingTarballs({ context: context, versions: [asked] }))).toEqual([asked]);
    expect(await context.store.has(asked)).toBe(true);
  });

  it('answers the failure of a download', async () =>
  {
    const { context } = await createSpecRun();
    const json = serveSpecVersion('json', 'pub fn read() {}\n');
    fakeRegistry.answerRoute(`GET ${buildTarballPath(json.name, json.version)}`, [UNREACHABLE_ANSWER]);

    expect(getSpecError(await downloadMissingTarballs({ context: context, versions: [json] })).code)
      .toBe('registry-unreachable');
    expect(await context.store.has(json)).toBe(false);
  });
});
