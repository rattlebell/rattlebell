import { beforeEach, describe, expect, it } from 'vitest';

import type { FakeRegistrySpecContext } from '../testing/command-context.ts';
import type { LockedRegistryVersion } from './locked-packages.ts';

import { buildBytesAnswer, fakeRegistry, UNREACHABLE_ANSWER } from '@rattlebell/contract/client.fixtures';
import { buildCiTarballPath, buildTarballPath } from '@rattlebell/contract/registry-layout';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { buildFakeRegistrySpecContext } from '../testing/command-context.ts';
import { specOfflineRun } from '../testing/offline-run.ts';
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

  it('asks for a tarball at the path of CI alone in CI', async () =>
  {
    const { context } = await createSpecRun();
    const ciContext = { ...context, env: { CI: 'true' } };
    const { version: json, bytes } = buildSpecReleaseTarball('json', { version: '1.0.0' });
    const ciPath = buildCiTarballPath(json.name, json.version);
    fakeRegistry.answerRoute(`GET ${ciPath}`, [buildBytesAnswer(200, bytes)]);

    expect(getSpecValue(await downloadMissingTarballs({ context: ciContext, versions: [json] }))).toEqual([json]);
    expect(await context.store.has(json)).toBe(true);
    expect(fakeRegistry.requests.map((request) => request.path)).toEqual([ciPath]);
  });

  it('asks for a tarball at the path without CI alone where CI is false', async () =>
  {
    const { context } = await createSpecRun();
    const json = serveSpecLibrary('json', 'pub fn read() {}\n');

    getSpecValue(await downloadMissingTarballs({ context: { ...context, env: { CI: 'false' } }, versions: [json] }));

    expect(fakeRegistry.requests.map((request) => request.path)).toEqual([buildTarballPath(json.name, json.version)]);
  });

  it.each([
    { failure: 'a refusal of 403', answer: buildBytesAnswer(403, null) },
    { failure: 'a refusal of 404', answer: buildBytesAnswer(404, null) },
    { failure: 'no answer', answer: UNREACHABLE_ANSWER },
    { failure: 'a web page', answer: buildBytesAnswer(200, new TextEncoder().encode('<!doctype html>')) },
  ])('takes the path without CI where the path of CI gives $failure', async (testCase) =>
  {
    const { context } = await createSpecRun();
    const ciContext = { ...context, env: { CI: 'true' } };
    const json = serveSpecLibrary('json', 'pub fn read() {}\n');
    const ciPath = buildCiTarballPath(json.name, json.version);
    fakeRegistry.answerRoute(`GET ${ciPath}`, [testCase.answer]);

    expect(getSpecValue(await downloadMissingTarballs({ context: ciContext, versions: [json] }))).toEqual([json]);
    expect(await context.store.has(json)).toBe(true);
    expect(fakeRegistry.requests.map((request) => request.path)).toEqual([
      ciPath,
      buildTarballPath(json.name, json.version),
    ]);
  });

  it('answers the same error in CI as outside it where both paths fail', async () =>
  {
    const { context } = await createSpecRun();
    const ciContext = { ...context, env: { CI: 'true' } };
    const { version: json } = buildSpecReleaseTarball('json', { version: '1.0.0' });
    const path = buildTarballPath(json.name, json.version);
    fakeRegistry.answerRoute(`GET ${buildCiTarballPath(json.name, json.version)}`, [buildBytesAnswer(403, null)]);
    fakeRegistry.answerRoute(`GET ${path}`, [buildBytesAnswer(404, null)]);

    const error = getSpecError(await downloadMissingTarballs({ context: ciContext, versions: [json] }));

    expect(error).toEqual(getSpecError(await downloadMissingTarballs({ context: context, versions: [json] })));
    expect(error.message).toContain(path);
  });
});
