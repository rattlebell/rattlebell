import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { PackedArchive } from '@rattlebell/archive/pack';
import type * as PackModule from '@rattlebell/archive/pack';
import type { VersionCheckState } from '@rattlebell/contract/checks';
import type { BellError, BellErrorCode, BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { MockInstance } from 'vitest';

import { writeFolderFiles } from '@rattlebell/archive/folder-files';
import { packPackageFolder } from '@rattlebell/archive/pack';
import { bellErrorStatus } from '@rattlebell/contract/errors';
import { projectManifestSchema, publishedManifestSchema } from '@rattlebell/contract/manifest';
import { packageNameSchema } from '@rattlebell/contract/names';
import {
  buildSpecPackageDocumentFromVersions,
  buildSpecPackageVersion,
} from '@rattlebell/contract/package-document.fixtures';
import { integritySchema, versionSchema } from '@rattlebell/contract/versions';

import type { CommandContext, CommandEvent } from '../command.ts';
import type { Project } from '../lib/project.ts';
import type { LocalPackage } from '../resolve/resolve.ts';
import type { PublishResult } from './publish.ts';

import { formatByteSize } from '../lib/format-byte-size.ts';
import { loadLocalPackages, loadProject } from '../lib/project.ts';
import { createPackageStore } from '../lib/store.ts';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { buildSpecCommandContextFromFetch, SPEC_REGISTRY_URL } from '../testing/command-context.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { specOfflineRun } from '../testing/offline-run.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { publishCommand } from './publish.ts';

vi.mock('../lib/project.ts', () =>
{
  return {
    loadProject: vi.fn<(startFolderPath: string) => Promise<BellResult<Project>>>(),
    loadLocalPackages: vi.fn<(project: Project) => Promise<BellResult<Record<PackageName, LocalPackage>>>>(),
  };
});

vi.mock('@rattlebell/archive/pack', () =>
{
  return { packPackageFolder: vi.fn<(folderPath: string) => Promise<BellResult<PackedArchive>>>() };
});

const actualPackModule = await vi.importActual<typeof PackModule>('@rattlebell/archive/pack');

const TOKEN = 'bell_cli_secret';
const GITHUB_OIDC_URL = 'https://pipelines.actions.test/oidc/token?api-version=2.0';
const GITHUB_REQUEST_TOKEN = 'actions_request_token_not_for_eyes';
const OIDC_TOKEN = 'oidc.jwt.not_for_eyes';
const EXCHANGED_SECRET = 'bell_oidc_exchanged_not_for_eyes';
const EXCHANGE_URL = `${SPEC_REGISTRY_URL}/api/v1/packages/acme__file_path/trusted-publishing/exchange`;
const OIDC_OFFER_ENV = {
  GITHUB_ACTIONS: 'true',
  ACTIONS_ID_TOKEN_REQUEST_URL: GITHUB_OIDC_URL,
  ACTIONS_ID_TOKEN_REQUEST_TOKEN: GITHUB_REQUEST_TOKEN,
};
const UPLOAD_ID = 'upload_0123456789abcdef';
const UPLOAD_URL = 'https://bucket.rattlebell.test/tarballs/acme__file_path-1.2.0.tgz?X-Signature=presigned_secret';
const PUBLISHED_AT = '2026-01-01T00:00:05.000Z';
const START_URL = `${SPEC_REGISTRY_URL}/api/v1/packages/acme__file_path/versions/1.2.0/upload`;
const FINALIZE_URL = `${SPEC_REGISTRY_URL}/api/v1/packages/acme__file_path/versions/1.2.0/finalize`;
const DOCUMENT_URL = `${SPEC_REGISTRY_URL}/api/v1/packages/acme__file_path/document`;

const packageName = packageNameSchema.parse('acme__file_path');
const version = versionSchema.parse('1.2.0');
const integrity = integritySchema.parse(`sha256-${'A'.repeat(43)}=`);
const packedBytes = new Uint8Array([31, 139, 8, 0, 1, 2, 3, 4]);
const entryPaths = ['rattlebell.json', 'src/lib.rt'];
const uploadHeaders = { 'content-type': 'application/gzip', 'x-amz-checksum-sha256': 'AAAA' };

const manifestFields = {
  name: 'acme__file_path',
  version: '1.2.0',
  description: 'Paths of files.',
  license: 'MIT',
};

const projectManifest = projectManifestSchema.parse({ ...manifestFields, dependencies: { text_case: '^1.0.0' } });

const packedArchive: PackedArchive = {
  bytes: packedBytes,
  integrity: integrity,
  manifest: publishedManifestSchema.parse({ ...manifestFields, dependencies: { text_case: '^1.0.0' } }),
  entryPaths: entryPaths,
  nestedPackagePaths: [],
};

type RecordedRequest = {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
};

type SpecLogEntry =
  | { kind: 'request'; request: RecordedRequest; }
  | { kind: 'event'; event: CommandEvent; };

type SpecStep = 'github' | 'exchange' | 'start' | 'upload' | 'finalize' | 'document';

type SpecAnswers = Record<SpecStep, () => Promise<Response>>;

type RouteErrorCode = { [TCode in BellErrorCode]: (typeof bellErrorStatus)[TCode] extends number ? TCode : never; }[
  BellErrorCode
];

const buildJsonResponse = (body: unknown): Promise<Response> =>
{
  return Promise.resolve(Response.json(body));
};

const buildErrorResponse = (code: RouteErrorCode): () => Promise<Response> =>
{
  const error: BellError = { code: code, message: `The registry answered ${code}.`, fix: `Fix ${code}.` };

  return () =>
  {
    return Promise.resolve(Response.json(error, { status: bellErrorStatus[code] }));
  };
};

const answerDocument = (platform: VersionCheckState): Promise<Response> =>
{
  return buildJsonResponse(buildSpecPackageDocumentFromVersions({
    name: packageName,
    versions: [
      buildSpecPackageVersion({ name: packageName, version: '2.0.0', platform: 'accepted' }),
      buildSpecPackageVersion({ name: packageName, version: version, integrity: integrity, platform: platform }),
    ],
  }));
};

const defaultAnswers: SpecAnswers = {
  document: () => answerDocument('accepted'),
  github: () =>
  {
    return buildJsonResponse({ value: OIDC_TOKEN });
  },
  exchange: () =>
  {
    return buildJsonResponse({ secret: EXCHANGED_SECRET, expiresAt: '2026-01-01T00:15:00.000Z' });
  },
  start: () =>
  {
    return buildJsonResponse({ uploadId: UPLOAD_ID, upload: { url: UPLOAD_URL, headers: uploadHeaders } });
  },
  upload: () =>
  {
    return Promise.resolve(new Response(null, { status: 200 }));
  },
  finalize: () =>
  {
    return buildJsonResponse({
      name: 'acme__file_path',
      version: '1.2.0',
      integrity: integrity,
      publishedAt: PUBLISHED_AT,
    });
  },
};

const findSpecStep = (method: string, url: string): SpecStep =>
{
  if (method === 'GET' && url === DOCUMENT_URL)
  {
    return 'document';
  }

  if (method === 'PUT')
  {
    return 'upload';
  }

  if (url.startsWith('https://pipelines.actions.test/'))
  {
    return 'github';
  }

  if (url.endsWith('/trusted-publishing/exchange'))
  {
    return 'exchange';
  }

  if (url.endsWith('/finalize'))
  {
    return 'finalize';
  }

  return 'start';
};

const recordRequestBody = (body: RequestInit['body']): unknown =>
{
  if (typeof body === 'string')
  {
    return JSON.parse(body);
  }

  return body ?? null;
};

type SpecRun = {
  context: CommandContext;
  log: SpecLogEntry[];
  requests: () => RecordedRequest[];
};

const buildSpecRun = (params: {
  token: string | null;
  env?: Record<string, string>;
  answers?: Partial<SpecAnswers>;
}): SpecRun =>
{
  const log: SpecLogEntry[] = [];
  const answers = { ...defaultAnswers, ...params.answers };

  const recordingFetch = (input: string | URL | Request, init?: RequestInit): Promise<Response> =>
  {
    const url = input instanceof Request ? input.url : input.toString();
    const method = init?.method ?? 'GET';

    log.push({
      kind: 'request',
      request: {
        method: method,
        url: url,
        headers: Object.fromEntries(new Headers(init?.headers).entries()),
        body: recordRequestBody(init?.body),
      },
    });

    return answers[findSpecStep(method, url)]();
  };

  const context = buildSpecCommandContextFromFetch({
    cwd: '/project/src',
    env: params.env ?? {},
    fetch: recordingFetch,
    store: createPackageStore('/nowhere/store'),
    token: params.token,
    report: (event) =>
    {
      log.push({ kind: 'event', event: event });
    },
  });

  return {
    context: context,
    log: log,
    requests: () =>
    {
      return log.flatMap((entry) => entry.kind === 'request' ? [entry.request] : []);
    },
  };
};

const arrangeSpecProject = (folderPath: string, ownFields: Record<string, unknown>): void =>
{
  vi.mocked(loadProject).mockResolvedValue({
    success: true,
    value: { folderPath: folderPath, manifest: projectManifestSchema.parse({ ...manifestFields, ...ownFields }) },
  });
};

const runPublish = (run: SpecRun, isDryRun: boolean, wait = false): Promise<BellResult<PublishResult>> =>
{
  return publishCommand.run(
    { options: { 'private': false, 'public': false, 'dry-run': isDryRun, 'wait': wait }, positionals: [] },
    run.context,
  );
};

const buildSpecError = (code: BellErrorCode): BellError =>
{
  return { code: code, message: `The step failed with ${code}.`, fix: `Fix ${code}.` };
};

describe('publishCommand', () =>
{
  let terminalSpies: Record<string, MockInstance> = {};
  let project: Project;

  beforeEach(async () =>
  {
    // On disk, since the command reads crates/ and bins/ itself.
    project = { folderPath: await createTemporaryFolder(), manifest: projectManifest };

    vi.mocked(loadProject).mockReset().mockResolvedValue({ success: true, value: project });
    vi.mocked(loadLocalPackages).mockReset().mockResolvedValue({ success: true, value: {} });
    vi.mocked(packPackageFolder).mockReset().mockResolvedValue({ success: true, value: packedArchive });

    terminalSpies = {
      'process.stdout.write': vi.spyOn(process.stdout, 'write').mockImplementation(() => true),
      'process.stderr.write': vi.spyOn(process.stderr, 'write').mockImplementation(() => true),
      'console.log': vi.spyOn(console, 'log').mockImplementation(() => undefined),
      'console.info': vi.spyOn(console, 'info').mockImplementation(() => undefined),
      'console.warn': vi.spyOn(console, 'warn').mockImplementation(() => undefined),
      'console.error': vi.spyOn(console, 'error').mockImplementation(() => undefined),
      'console.debug': vi.spyOn(console, 'debug').mockImplementation(() => undefined),
    };
  });

  afterEach(() =>
  {
    const writersCalled = Object.entries(terminalSpies).flatMap(([name, spy]) =>
    {
      return spy.mock.calls.length > 0 ? [name] : [];
    });

    for (const spy of Object.values(terminalSpies))
    {
      spy.mockRestore();
    }

    expect(writersCalled).toEqual([]);
  });

  it('answers the packed name, version, integrity, size, and entry paths with --dry-run and sends no request', async () =>
  {
    const run = buildSpecRun({ token: null });

    expect(await runPublish(run, true)).toEqual({
      success: true,
      value: {
        isDryRun: true,
        name: packageName,
        version: version,
        integrity: integrity,
        sizeBytes: packedBytes.length,
        entryPaths: entryPaths,
      },
    });
    expect(loadProject).toHaveBeenCalledWith('/project/src');
    expect(packPackageFolder).toHaveBeenCalledWith(project.folderPath);
    expect(run.log).toEqual([]);
  });

  it('names one file below target/ beside the full list of a dry run', async () =>
  {
    const generated = Array.from({ length: 50 }, (_, index) => `target/debug/generated-${index}.rs`);
    const paths = [...entryPaths, ...generated];
    vi.mocked(packPackageFolder).mockResolvedValue({ success: true, value: { ...packedArchive, entryPaths: paths } });
    const run = buildSpecRun({ token: null });

    expect(await runPublish(run, true)).toMatchObject({ success: true, value: { entryPaths: paths } });
    expect(run.log).toEqual([{
      kind: 'event',
      event: {
        kind: 'notice',
        text:
          'The package includes target/debug/generated-0.rs. The list in .gitignore does not apply to a package. To leave files out, move them outside the package folder. Run `bell publish --dry-run` to see every file.',
      },
    }]);
  });

  it('gives the notice before the first request', async () =>
  {
    const paths = [...entryPaths, 'target/generated.rs'];
    vi.mocked(packPackageFolder).mockResolvedValue({ success: true, value: { ...packedArchive, entryPaths: paths } });
    const run = buildSpecRun({ token: TOKEN });

    expect(await runPublish(run, false)).toMatchObject({ success: true });
    const [first] = run.log;
    expect(first?.kind === 'event' && first.event.kind === 'notice' ? first.event.text : null).toContain(
      'includes target/generated.rs.',
    );
    expect(run.log[1]?.kind).toBe('request');
  });

  describe('--wait', () =>
  {
    afterEach(() =>
    {
      vi.useRealTimers();
    });

    // The command reads the package from the disk before it sets its first timer, and no fake clock moves the disk.
    const advanceWait = async (durationMs: number): Promise<void> =>
    {
      await vi.waitFor(() => expect(vi.getTimerCount()).toBeGreaterThan(0));
      await vi.advanceTimersByTimeAsync(durationMs);
    };

    it('never waits for a dry run and never reads the registry after a failed publish', async () =>
    {
      const dry = buildSpecRun({ token: null });
      const failed = buildSpecRun({ token: TOKEN, answers: { finalize: buildErrorResponse('version-exists') } });

      expect(getSpecValue(await runPublish(dry, true, true)).isDryRun).toBe(true);
      expect(dry.requests()).toEqual([]);
      expect(getSpecError(await runPublish(failed, false, true)).code).toBe('version-exists');
      expect(failed.requests().map((request) => request.url)).toEqual([START_URL, UPLOAD_URL, FINALIZE_URL]);
    });

    it('polls only the package document after finalizing once, until this version is accepted', async () =>
    {
      vi.useFakeTimers();
      const document = vi.fn(defaultAnswers.document)
        .mockImplementationOnce(buildErrorResponse('not-found'))
        .mockImplementationOnce(() => answerDocument('pending'));
      const run = buildSpecRun({ token: TOKEN, answers: { document: document } });
      const published = runPublish(run, false, true);

      await advanceWait(20_000);
      const result = getSpecValue(await published);

      expect(result).toMatchObject({ publishedAt: PUBLISHED_AT, platformCheck: { state: 'accepted' } });
      expect(publishCommand.exitStatus?.(result)).toBe(0);
      expect(drawSpecResult(publishCommand, result).plain).toContain('The platform accepted this version');
      expect(run.requests().map((request) => request.url)).toEqual([
        START_URL,
        UPLOAD_URL,
        FINALIZE_URL,
        DOCUMENT_URL,
        DOCUMENT_URL,
        DOCUMENT_URL,
      ]);
      expect(vi.getTimerCount()).toBe(0);
    });

    it.each<VersionCheckState>(['refused', 'uncheckable', 'undecided', 'not-checked'])(
      'keeps the published version and fails the job for a check that is %s',
      async (state) =>
      {
        const run = buildSpecRun({ token: TOKEN, answers: { document: () => answerDocument(state) } });
        const result = getSpecValue(await runPublish(run, false, true));

        expect(result).toMatchObject({ publishedAt: PUBLISHED_AT, platformCheck: { state: state } });
        expect(publishCommand.exitStatus?.(result)).toBe(2);
        const { plain, person } = drawSpecResult(publishCommand, result);

        expect(plain).toContain('Published @acme/file_path 1.2.0');
        expect(plain).toContain('bell info --registry https://r.test @acme/file_path@1.2.0');
        expect(person).toContain('b info --registry https://r.test @acme/file_path@1.2.0');
        expect(run.requests()).toHaveLength(4);
      },
    );

    it.each([
      { title: 'another package', name: 'another', integrity: integrity, unpublished: false, state: 'mismatch' },
      {
        title: 'another archive',
        name: packageName,
        integrity: `sha256-${'B'.repeat(43)}=`,
        unpublished: false,
        state: 'mismatch',
      },
      {
        title: 'a withdrawn version',
        name: packageName,
        integrity: integrity,
        unpublished: true,
        state: 'unpublished',
      },
    ])('ignores the acceptance of $title', async (entry) =>
    {
      const row = buildSpecPackageVersion({
        name: entry.name,
        version: version,
        integrity: entry.integrity,
        state: entry.unpublished ? 'unpublished' : 'published',
      });
      const run = buildSpecRun({
        token: TOKEN,
        answers: {
          document: () =>
            buildJsonResponse(buildSpecPackageDocumentFromVersions({ name: entry.name, versions: [row] })),
        },
      });
      const result = getSpecValue(await runPublish(run, false, true));

      expect(result).toMatchObject({ publishedAt: PUBLISHED_AT, platformCheck: { state: entry.state } });
      expect(publishCommand.exitStatus?.(result)).toBe(2);
    });

    it('cannot confirm a receipt for a different version, even if the requested one is accepted', async () =>
    {
      const run = buildSpecRun({
        token: TOKEN,
        answers: {
          finalize: () =>
            buildJsonResponse({ name: packageName, version: '2.0.0', integrity: integrity, publishedAt: PUBLISHED_AT }),
        },
      });
      const result = getSpecValue(await runPublish(run, false, true));

      expect(result).toMatchObject({ publishedAt: PUBLISHED_AT, platformCheck: { state: 'mismatch' } });
      expect(publishCommand.exitStatus?.(result)).toBe(2);
      expect(run.requests()).toHaveLength(3);
    });

    it('reads the public document without the token exchanged for a trusted publish', async () =>
    {
      const run = buildSpecRun({ token: null, env: OIDC_OFFER_ENV });
      const result = getSpecValue(await runPublish(run, false, true));
      const last = run.requests().at(-1);

      expect(result).toMatchObject({ platformCheck: { state: 'accepted' } });
      expect(last?.url).toBe(DOCUMENT_URL);
      expect(last?.headers['authorization']).toBeUndefined();
    });

    it('shows a lookup failure without losing the publication receipt', async () =>
    {
      const run = buildSpecRun({ token: TOKEN, answers: { document: buildErrorResponse('rate-limited') } });
      const result = getSpecValue(await runPublish(run, false, true));

      expect(result).toMatchObject({
        publishedAt: PUBLISHED_AT,
        platformCheck: { state: 'unavailable', error: { code: 'rate-limited' } },
      });
      expect(publishCommand.exitStatus?.(result)).toBe(2);
      expect(drawSpecResult(publishCommand, result).plain).toContain('The registry answered rate-limited.');
    });

    it('aborts an unfinished read at the same deadline', async () =>
    {
      vi.useFakeTimers();
      const run = buildSpecRun({ token: TOKEN });
      const send = run.context.fetch;
      const aborted = vi.fn<() => void>();

      run.context.fetch = (input, init) =>
      {
        const url = input instanceof Request ? input.url : input.toString();

        if (url !== DOCUMENT_URL || !init?.signal)
        {
          return send(input, init);
        }

        const signal = init.signal;

        return new Promise<Response>((_resolve, reject) =>
        {
          signal.addEventListener('abort', () =>
          {
            aborted();
            reject(new Error('Read aborted'));
          }, { once: true });
        });
      };

      const published = runPublish(run, false, true);

      await advanceWait(600_000);
      expect(getSpecValue(await published)).toMatchObject({ platformCheck: { state: 'timed-out' } });
      expect(aborted).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    });

    it('stops polling after ten minutes with no request or timer left', async () =>
    {
      vi.useFakeTimers();
      const run = buildSpecRun({ token: TOKEN, answers: { document: () => answerDocument('pending') } });
      const published = runPublish(run, false, true);

      await advanceWait(600_000);
      const result = getSpecValue(await published);

      expect(result).toMatchObject({ publishedAt: PUBLISHED_AT, platformCheck: { state: 'timed-out' } });
      expect(publishCommand.exitStatus?.(result)).toBe(2);
      expect(run.requests().filter((request) => request.method !== 'GET')).toHaveLength(3);
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  it('names what it published in both forms, and with --dry-run each file it would publish', () =>
  {
    const archive = { name: packageName, version: version, integrity: integrity, sizeBytes: 34_120 };

    expect(drawSpecResult(publishCommand, { ...archive, isDryRun: false, publishedAt: PUBLISHED_AT })).toEqual({
      person: `
  ✓ Published @acme/file_path 1.2.0
    34 kB
    ${integrity}
`,
      plain: `Published @acme/file_path 1.2.0
  34 kB
  ${integrity}
`,
    });
    expect(drawSpecResult(publishCommand, { ...archive, isDryRun: true, entryPaths: entryPaths })).toEqual({
      person: `
  ✓ Packed @acme/file_path 1.2.0 and published nothing
    34 kB · 2 files
    ${integrity}

    rattlebell.json
    src/lib.rt

  Next   b publish
`,
      plain: `Packed @acme/file_path 1.2.0 and published nothing
  34 kB · 2 files
  ${integrity}
  rattlebell.json
  src/lib.rt
`,
    });
  });

  it('starts, uploads the packed bytes with exactly the headers of the start, and finalizes', async () =>
  {
    const run = buildSpecRun({ token: TOKEN });

    expect(await runPublish(run, false)).toEqual({
      success: true,
      value: {
        isDryRun: false,
        name: packageName,
        version: version,
        integrity: integrity,
        sizeBytes: packedBytes.length,
        publishedAt: PUBLISHED_AT,
      },
    });

    const registryHeaders = {
      'accept': 'application/json',
      'authorization': `Bearer ${TOKEN}`,
      'content-type': 'application/json',
    };

    expect(run.log).toEqual([
      {
        kind: 'request',
        request: {
          method: 'POST',
          url: START_URL,
          headers: registryHeaders,
          body: { sizeBytes: packedBytes.length, integrity: integrity },
        },
      },
      {
        kind: 'event',
        event: {
          kind: 'activity',
          label: `Uploading @acme/file_path 1.2.0, ${formatByteSize(packedBytes.length)}`,
          progress: null,
        },
      },
      { kind: 'request', request: { method: 'PUT', url: UPLOAD_URL, headers: uploadHeaders, body: packedBytes } },
      { kind: 'event', event: { kind: 'activity', label: 'Finalizing @acme/file_path 1.2.0', progress: null } },
      {
        kind: 'request',
        request: { method: 'POST', url: FINALIZE_URL, headers: registryHeaders, body: { uploadId: UPLOAD_ID } },
      },
    ]);
  });

  it('refuses a file whose path holds an equals sign through the real pack, and sends no request', async () =>
  {
    const folderPath = await createTemporaryFolder();
    const run = buildSpecRun({ token: TOKEN });

    await writeFolderFiles(folderPath, {
      'rattlebell.json': JSON.stringify(manifestFields),
      'specs/a=b.antt': 'theorem',
    });
    arrangeSpecProject(folderPath, {});
    vi.mocked(packPackageFolder).mockImplementation(actualPackModule.packPackageFolder);

    const error = getSpecError(await runPublish(run, false));

    expect(error.code).toBe('archive-entry-refused');
    expect(error.message).toContain('"specs/a=b.antt" is refused: the path holds an equals sign');
    expect(run.requests()).toEqual([]);
  });

  it.each([false, true])(
    'refuses an internal crate without a root file before it packs or sends anything with --dry-run %s',
    async (isDryRun) =>
    {
      const run = buildSpecRun({ token: TOKEN });

      await writeFolderFiles(project.folderPath, { 'crates/codec/src/parse.rt': 'lib' });

      const error = getSpecError(await runPublish(run, isDryRun));

      expect(error.code).toBe('invalid-package-folder');
      expect(error.message).toContain('the folder "crates/codec" holds no regular file at src/lib.rt or src/lib.rs');
      expect(packPackageFolder).not.toHaveBeenCalled();
      expect(run.log).toEqual([]);
    },
  );

  it('refuses an archive without the root file of the package and sends nothing', async () =>
  {
    const run = buildSpecRun({ token: TOKEN });

    vi.mocked(packPackageFolder).mockResolvedValue({
      success: true,
      value: { ...packedArchive, entryPaths: ['rattlebell.json'], nestedPackagePaths: ['src'] },
    });

    const error = getSpecError(await runPublish(run, false));

    expect(error.code).toBe('invalid-package-folder');
    expect(error.message).toContain('would lack "src/lib.rt", the root file of the package');
    expect(run.log).toEqual([]);
  });

  it('passes on version-unsatisfied of the path dependencies ahead of a fault below crates/', async () =>
  {
    const failure = { success: false as const, error: buildSpecError('version-unsatisfied') };

    await writeFolderFiles(project.folderPath, { 'crates/codec/src/parse.rt': 'lib' });
    vi.mocked(loadLocalPackages).mockResolvedValue(failure);

    expect(await runPublish(buildSpecRun({ token: TOKEN }), false)).toEqual(failure);
  });

  it('tells after the pack that the package is packed without the overrides of rattlebell.json', async () =>
  {
    const run = buildSpecRun({ token: null });

    arrangeSpecProject(project.folderPath, {
      dependencies: { text_case: '^1.0.0' },
      overrides: { acme__glob: '^2.0.0', text_case: '1.4.0' },
    });

    expect(await runPublish(run, true)).toMatchObject({
      success: true,
      value: { isDryRun: true, integrity: integrity },
    });
    expect(run.log).toEqual([
      {
        kind: 'event',
        event: {
          kind: 'notice',
          text:
            'rattlebell.json overrides @acme/glob, text_case. The package is packed without these overrides, so a project that depends on it resolves the ranges the package declares.',
        },
      },
    ]);
  });

  it('tells after the pack that the package carries the unsafeDependencies of rattlebell.json as dependencies', async () =>
  {
    const run = buildSpecRun({ token: null });

    arrangeSpecProject(project.folderPath, {
      dependencies: { text_case: '^1.0.0' },
      unsafeDependencies: { acme__glob: '^2.0.0', left_pad: '1.4.0' },
    });

    expect(await runPublish(run, true)).toMatchObject({
      success: true,
      value: { isDryRun: true, integrity: integrity },
    });
    expect(run.log).toEqual([
      {
        kind: 'event',
        event: {
          kind: 'notice',
          text:
            'rattlebell.json lists @acme/glob, left_pad in unsafeDependencies; the package carries them as dependencies, so a project that installs it needs a version the platform accepted or its own entry in unsafeDependencies.',
        },
      },
    ]);
  });

  it('tells after the pack which folders it left out as packages of their own', async () =>
  {
    const run = buildSpecRun({ token: null });

    vi.mocked(packPackageFolder).mockResolvedValue({
      success: true,
      value: { ...packedArchive, nestedPackagePaths: ['samples/demo', 'src/a\u009B2J'] },
    });

    expect(await runPublish(run, true)).toMatchObject({
      success: true,
      value: { isDryRun: true, integrity: integrity },
    });
    expect(run.log).toEqual([
      {
        kind: 'event',
        event: {
          kind: 'notice',
          text: String
            .raw`The package is packed without "samples/demo", "src/a\u009b2J", since a folder with a rattlebell.json of its own is another package, which is published from there.`,
        },
      },
    ]);
  });

  it('passes on version-unsatisfied of the path dependencies before it packs or sends anything', async () =>
  {
    const run = buildSpecRun({ token: TOKEN });
    const failure = { success: false as const, error: buildSpecError('version-unsatisfied') };

    vi.mocked(loadLocalPackages).mockResolvedValue(failure);

    expect(await runPublish(run, false)).toEqual(failure);
    expect(loadLocalPackages).toHaveBeenCalledWith(project);
    expect(packPackageFolder).not.toHaveBeenCalled();
    expect(run.log).toEqual([]);
  });

  it.each([false, true])(
    'refuses a private project as private-package-refused ahead of its path dependency with --dry-run %s',
    async (isDryRun) =>
    {
      const run = buildSpecRun({ token: TOKEN });

      arrangeSpecProject('/project', {
        private: true,
        dependencies: { acme__glob: { path: '../glob' } },
      });

      const outcome = await runPublish(run, isDryRun);

      expect(outcome).toMatchObject({ success: false, error: { code: 'private-package-refused' } });
      expect(outcome.success ? null : outcome.error.message).toContain('@acme/file_path');
      expect(packPackageFolder).not.toHaveBeenCalled();
      expect(run.log).toEqual([]);
    },
  );

  it('refuses a project with an entry in failedProofDependencies before it reads path dependencies or sends anything', async () =>
  {
    const run = buildSpecRun({ token: TOKEN });

    arrangeSpecProject('/project', { failedProofDependencies: { ratgrep: '0.1.0' } });

    expect(await runPublish(run, false)).toMatchObject({ success: false, error: { code: 'version-not-accepted' } });
    expect(loadLocalPackages).not.toHaveBeenCalled();
    expect(packPackageFolder).not.toHaveBeenCalled();
    expect(run.log).toEqual([]);
  });

  it('passes on manifest-not-found outside a project and sends no request', async () =>
  {
    const run = buildSpecRun({ token: TOKEN });
    const failure = { success: false as const, error: buildSpecError('manifest-not-found') };

    vi.mocked(loadProject).mockResolvedValue(failure);

    expect(await runPublish(run, false)).toEqual(failure);
    expect(packPackageFolder).not.toHaveBeenCalled();
    expect(run.log).toEqual([]);
  });

  it('passes on archive-entry-refused of the pack and sends no request', async () =>
  {
    const run = buildSpecRun({ token: TOKEN });
    const failure = { success: false as const, error: buildSpecError('archive-entry-refused') };

    vi.mocked(packPackageFolder).mockResolvedValue(failure);

    expect(await runPublish(run, false)).toEqual(failure);
    expect(run.log).toEqual([]);
  });

  it('answers not-logged-in without a token and sends no request', async () =>
  {
    const run = buildSpecRun({ token: null });

    expect(await runPublish(run, false)).toMatchObject({
      success: false,
      error: { code: 'not-logged-in', fix: expect.stringContaining(SPEC_REGISTRY_URL) as unknown },
    });
    expect(run.log).toEqual([]);
  });

  it('answers not-logged-in naming id-token: write and RATTLEBELL_TOKEN in a job without an OIDC token', async () =>
  {
    const run = buildSpecRun({ token: null, env: { GITHUB_ACTIONS: 'true' } });
    const outcome = await runPublish(run, false);

    expect(outcome).toMatchObject({ success: false, error: { code: 'not-logged-in' } });
    expect(outcome.success ? null : outcome.error.fix).toContain('id-token: write');
    expect(outcome.success ? null : outcome.error.fix).toContain('RATTLEBELL_TOKEN');
    expect(run.log).toEqual([]);
  });

  it('publishes with the token of the context over an OIDC token the job offers and requests nothing of GitHub', async () =>
  {
    const run = buildSpecRun({ token: TOKEN, env: OIDC_OFFER_ENV });

    expect(await runPublish(run, false)).toMatchObject({ success: true, value: { isDryRun: false } });
    expect(run.requests().map((request) => request.url)).toEqual([START_URL, UPLOAD_URL, FINALIZE_URL]);
    expect(run.requests()[0]?.headers['authorization']).toBe(`Bearer ${TOKEN}`);
  });

  it('exchanges the OIDC token of the job without a token and publishes with the exchanged secret', async () =>
  {
    const run = buildSpecRun({ token: null, env: OIDC_OFFER_ENV });
    const outcome = await runPublish(run, false);

    expect(outcome).toEqual({
      success: true,
      value: {
        isDryRun: false,
        name: packageName,
        version: version,
        integrity: integrity,
        sizeBytes: packedBytes.length,
        publishedAt: PUBLISHED_AT,
      },
    });

    const githubUrl = new URL(GITHUB_OIDC_URL);

    githubUrl.searchParams.set('audience', SPEC_REGISTRY_URL);

    const exchangedHeaders = {
      'accept': 'application/json',
      'authorization': `Bearer ${EXCHANGED_SECRET}`,
      'content-type': 'application/json',
    };

    expect(run.log).toEqual([
      {
        kind: 'event',
        event: {
          kind: 'notice',
          text: 'Exchanging the OIDC token of this GitHub Actions job for a token that publishes @acme/file_path.',
        },
      },
      {
        kind: 'request',
        request: {
          method: 'GET',
          url: githubUrl.toString(),
          headers: { 'accept': 'application/json', 'authorization': `bearer ${GITHUB_REQUEST_TOKEN}` },
          body: null,
        },
      },
      {
        kind: 'request',
        request: {
          method: 'POST',
          url: EXCHANGE_URL,
          headers: { 'accept': 'application/json', 'content-type': 'application/json' },
          body: { oidcToken: OIDC_TOKEN },
        },
      },
      {
        kind: 'request',
        request: {
          method: 'POST',
          url: START_URL,
          headers: exchangedHeaders,
          body: { sizeBytes: packedBytes.length, integrity: integrity },
        },
      },
      {
        kind: 'event',
        event: {
          kind: 'activity',
          label: `Uploading @acme/file_path 1.2.0, ${formatByteSize(packedBytes.length)}`,
          progress: null,
        },
      },
      { kind: 'request', request: { method: 'PUT', url: UPLOAD_URL, headers: uploadHeaders, body: packedBytes } },
      { kind: 'event', event: { kind: 'activity', label: 'Finalizing @acme/file_path 1.2.0', progress: null } },
      {
        kind: 'request',
        request: { method: 'POST', url: FINALIZE_URL, headers: exchangedHeaders, body: { uploadId: UPLOAD_ID } },
      },
    ]);

    const events = run.log.flatMap((entry) => entry.kind === 'event' ? [entry.event] : []);

    for (const secret of [GITHUB_REQUEST_TOKEN, OIDC_TOKEN, EXCHANGED_SECRET])
    {
      expect(JSON.stringify(outcome)).not.toContain(secret);
      expect(JSON.stringify(events)).not.toContain(secret);
    }
  });

  it('requests and exchanges nothing with --dry-run when the job offers an OIDC token', async () =>
  {
    const run = buildSpecRun({ token: null, env: OIDC_OFFER_ENV });

    expect(await runPublish(run, true)).toMatchObject({ success: true, value: { isDryRun: true } });
    expect(run.log).toEqual([]);
  });

  it('ends offline with network-required before it asks GitHub, and still packs with --dry-run', async () =>
  {
    const run = buildSpecRun({ token: null, env: OIDC_OFFER_ENV });
    const offlineRun: SpecRun = {
      ...run,
      context: { ...run.context, offline: specOfflineRun },
    };

    expect(getSpecError(await runPublish(offlineRun, false)).code).toBe('network-required');
    expect(await runPublish(offlineRun, true)).toMatchObject({ success: true, value: { isDryRun: true } });
    expect(run.log).toEqual([]);
  });

  it.each(['oidc-token-refused', 'no-trusted-publisher', 'github-unreachable'] as const)(
    'passes on %s of the exchange with the message and fix of the registry and starts nothing',
    async (code) =>
    {
      const run = buildSpecRun({ token: null, env: OIDC_OFFER_ENV, answers: { exchange: buildErrorResponse(code) } });
      const outcome = await runPublish(run, false);

      expect(outcome).toEqual({
        success: false,
        error: { code: code, message: `The registry answered ${code}.`, fix: `Fix ${code}.` },
      });
      expect(run.requests().map((request) => request.method)).toEqual(['GET', 'POST']);
      expect(JSON.stringify(outcome)).not.toContain(GITHUB_REQUEST_TOKEN);
      expect(JSON.stringify(outcome)).not.toContain(OIDC_TOKEN);
    },
  );

  it('passes on version-exists of the start and sends no upload', async () =>
  {
    const run = buildSpecRun({ token: TOKEN, answers: { start: buildErrorResponse('version-exists') } });

    expect(await runPublish(run, false)).toMatchObject({ success: false, error: { code: 'version-exists' } });
    expect(run.requests().map((request) => request.url)).toEqual([START_URL]);
  });

  it('answers registry-unreachable for a rejected upload, names only the origin, and sends no finalize', async () =>
  {
    const run = buildSpecRun({
      token: TOKEN,
      answers: {
        upload: () =>
        {
          return Promise.reject(new TypeError('fetch failed'));
        },
      },
    });

    const outcome = await runPublish(run, false);

    expect(outcome).toMatchObject({ success: false, error: { code: 'registry-unreachable' } });
    expect(JSON.stringify(outcome)).toContain('https://bucket.rattlebell.test');
    expect(JSON.stringify(outcome)).not.toContain('presigned_secret');
    expect(run.requests().map((request) => request.method)).toEqual(['POST', 'PUT']);
  });

  it('names the clock where a certificate on the way to the upload is not valid by it', async () =>
  {
    const cause = Object.assign(new Error('certificate has expired'), { code: 'CERT_HAS_EXPIRED' });
    const run = buildSpecRun({
      token: TOKEN,
      answers: { upload: () => Promise.reject(new TypeError('fetch failed', { cause: cause })) },
    });

    expect(getSpecError(await runPublish(run, false)).message).toBe(
      'The connection to https://bucket.rattlebell.test failed: by the clock of this machine, a certificate on the way is not valid.',
    );
  });

  it('answers upload-failed with the status for an upload answered 403 and sends no finalize', async () =>
  {
    const run = buildSpecRun({
      token: TOKEN,
      answers: {
        upload: () =>
        {
          return Promise.resolve(new Response('<Error>SignatureDoesNotMatch</Error>', { status: 403 }));
        },
      },
    });

    const outcome = await runPublish(run, false);

    expect(outcome).toMatchObject({ success: false, error: { code: 'upload-failed' } });
    expect(outcome.success ? null : outcome.error.message).toContain('403');
    expect(JSON.stringify(outcome)).not.toContain('presigned_secret');
    expect(run.requests().map((request) => request.method)).toEqual(['POST', 'PUT']);
  });

  it('passes on dependency-unsatisfied of the finalize', async () =>
  {
    const run = buildSpecRun({ token: TOKEN, answers: { finalize: buildErrorResponse('dependency-unsatisfied') } });

    expect(await runPublish(run, false)).toMatchObject({ success: false, error: { code: 'dependency-unsatisfied' } });
    expect(run.requests().map((request) => request.url)).toEqual([START_URL, UPLOAD_URL, FINALIZE_URL]);
  });
});
