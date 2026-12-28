import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';

import { DEFAULT_REGISTRY_URL } from '@rattlebell/contract/commands';
import { packageNameSchema, programNameSchema } from '@rattlebell/contract/names';
import { integrityToHexDigest, versionSchema } from '@rattlebell/contract/versions';

import type { CommandContext } from '../command.ts';
import type { ReadyProgram } from '../resolve/published-program.ts';
import type { SpecPerson } from '../testing/command-context.ts';
import type { SpecPublishedPackage } from '../testing/published-programs.ts';

import { createCompilerStore } from '../lib/compiler-store.ts';
import { buildNotStoredError, TOOLCHAIN_LIST_TEXT } from '../lib/offline.ts';
import { createProgramApprovals } from '../lib/program-approvals.ts';
import { createPackageStore } from '../lib/store.ts';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import {
  buildSpecPerson,
  listSpecNoticeTexts,
  SPEC_MAC_HOST,
  SPEC_SUPPORTED_HOST,
} from '../testing/command-context.ts';
import { specListedMacBuild, specLockedMacBuild } from '../testing/compiler-release.ts';
import { specOfflineRun } from '../testing/offline-run.ts';
import { buildSpecProgramCheck, buildSpecWithheldProgram } from '../testing/package-documents.ts';
import {
  answerBytes,
  answerRedirect,
  buildSpecProgramFile,
  listSpecFileRequests,
  setUpSpecPublishedPackage,
  SPEC_DOCUMENT_PATH,
  startSpecRegistry,
} from '../testing/published-programs.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { buildPublishedPrograms } from '../toolchain/published-build.ts';
import { buildRunDocumentLoader } from './install.ts';
import { bringPublishedPrograms, loadPublishedPackage } from './published-program.ts';

vi.mock('../toolchain/published-build.ts', async (importOriginal) =>
{
  return { ...await importOriginal<object>(), buildPublishedPrograms: vi.fn() };
});

const TOKEN = 'bell_cli_spec';
const CONFIRMED_CALL = 'bell x --yes --bin http @acme/http@1.2.0';
const HTTP = programNameSchema.parse('http');

const httpFile = buildSpecProgramFile('http', '#!/bin/sh\necho http\n');
const migrateFile = buildSpecProgramFile('migrate', '#!/bin/sh\necho migrate\n');

type BringOptions = {
  names?: string[];
  version?: string;
  wantedTarget?: string;
  isConfirmed?: boolean;
};

const bring = async (context: CommandContext, options: BringOptions = {}): Promise<BellResult<ReadyProgram[]>> =>
{
  const loaded = await loadPublishedPackage({
    context: context,
    loadDocument: buildRunDocumentLoader(context),
    name: packageNameSchema.parse('acme__http'),
    version: options.version === undefined ? null : versionSchema.parse(options.version),
    otherVersionFix: null,
  });

  if (!loaded.success)
  {
    return loaded;
  }

  return bringPublishedPrograms({
    context: context,
    loaded: loaded.value,
    names: (options.names ?? ['http']).map((name) => programNameSchema.parse(name)),
    wantedTarget: options.wantedTarget ?? null,
    isConfirmed: options.isConfirmed ?? false,
    commandText: 'bell x',
    confirmedCallText: CONFIRMED_CALL,
  });
};

const setUpHttp = (
  params: Partial<Parameters<typeof setUpSpecPublishedPackage>[0]> = {},
): Promise<SpecPublishedPackage> =>
{
  return setUpSpecPublishedPackage({ files: [httpFile], ...params });
};

const getHttpPath = (published: SpecPublishedPackage): string =>
{
  return join(published.programsFolderPath, integrityToHexDigest(httpFile.integrity), 'http');
};

// The question as the person read it, with one name for the registry in place of its random port.
const readQuestion = (person: SpecPerson, published: SpecPublishedPackage): string =>
{
  expect(person.questions).toHaveLength(1);

  return (person.questions[0] ?? '').replaceAll(published.registry.url, 'http://registry');
};

const expectNothingDownloaded = async (published: SpecPublishedPackage): Promise<void> =>
{
  expect(listSpecFileRequests(published.registry)).toEqual([]);
  await expect(readdir(published.programsFolderPath)).rejects.toMatchObject({ code: 'ENOENT' });
};

beforeEach(() =>
{
  vi.mocked(buildPublishedPrograms).mockReset();
});

describe('the download of published programs', () =>
{
  it('downloads each program once, says its size, and takes it from the store afterwards', async () =>
  {
    const published = await setUpHttp({ files: [httpFile, migrateFile] });
    const options = { names: ['http', 'migrate'], isConfirmed: true };

    const first = getSpecValue(await bring(published.context, options));
    const second = getSpecValue(await bring(published.context, options));

    expect(first.map((program) => program.name)).toEqual(['http', 'migrate']);
    expect(first[0]).toEqual({
      name: 'http',
      path: getHttpPath(published),
      integrity: httpFile.integrity,
      target: 'x86_64-linux',
      origin: 'proved',
    });
    expect(await readFile(first[1]?.path ?? '')).toEqual(migrateFile.bytes);
    expect(second).toEqual(first);
    expect(listSpecFileRequests(published.registry)).toHaveLength(2);
    expect(published.reportedEvents).toContainEqual({
      kind: 'activity',
      label: `Downloading http of @acme/http 1.2.0, ${httpFile.bytes.length} bytes`,
      progress: null,
    });
  });

  it('refuses a file of another SHA-256 and keeps nothing of it', async () =>
  {
    const otherBytes = Buffer.from(httpFile.bytes.toString().replace('http', 'evil'));
    const published = await setUpHttp({ answers: { [httpFile.program.path]: answerBytes(otherBytes) } });

    const error = getSpecError(await bring(published.context, { isConfirmed: true }));

    expect(error.code).toBe('integrity-mismatch');
    expect(await readdir(published.programsFolderPath)).toEqual([]);
  });

  it('follows the redirect of a file to another origin, and sends the token to neither', async () =>
  {
    const storage = await startSpecRegistry({ '/files/http?signature=a%2Fb': answerBytes(httpFile.bytes) });
    const published = await setUpHttp({
      token: TOKEN,
      answers: { [httpFile.program.path]: answerRedirect(`${storage.url}/files/http?signature=a%2Fb`) },
    });

    getSpecValue(await bring(published.context, { isConfirmed: true }));

    // The registry itself gets the token with its document, so the context holds one.
    expect(published.registry.requests).toEqual([
      { path: SPEC_DOCUMENT_PATH, authorization: `Bearer ${TOKEN}` },
      { path: httpFile.program.path, authorization: null },
    ]);
    expect(storage.requests).toEqual([{ path: '/files/http?signature=a%2Fb', authorization: null }]);
  });

  it('keeps the token from another origin the registry sends its document on to', async () =>
  {
    const other = await startSpecRegistry({});
    const published = await setUpHttp({
      token: TOKEN,
      answers: { [SPEC_DOCUMENT_PATH]: answerRedirect(`${other.url}/document`) },
    });

    expect(getSpecError(await bring(published.context)).code).toBe('not-found');
    expect(other.requests).toEqual([{ path: '/document', authorization: null }]);
  });

  it('asks for the path of the document as it stands, its query included', async () =>
  {
    const path = '/api/programs/x86_64-linux/http?revision=2&part=a%2Fb';
    const published = await setUpHttp({
      programs: [{ ...httpFile.program, path: path }],
      answers: { [path]: answerBytes(httpFile.bytes) },
    });

    getSpecValue(await bring(published.context, { isConfirmed: true }));

    expect(listSpecFileRequests(published.registry)).toEqual([{ path: path, authorization: null }]);
  });

  it('answers program-unavailable for a file the registry lists and does not send', async () =>
  {
    const published = await setUpHttp({
      answers: {
        [httpFile.program.path]: (_, response) =>
        {
          response.writeHead(503);
          response.end();
        },
      },
    });

    const error = getSpecError(await bring(published.context, { isConfirmed: true }));

    expect(error.code).toBe('program-unavailable');
    expect(error.message).toContain('The program http of @acme/http 1.2.0 is not available at the moment');
    expect(error.message).toContain('answered with the status 503');
  });
});

describe('what refuses a program before the question', () =>
{
  it.each([
    {
      title: 'x86-64 Linux without AVX2',
      host: { ...SPEC_SUPPORTED_HOST, loadCpuInfoText: () => Promise.resolve('flags\t\t: fpu sse2 avx\n') },
      options: {},
      code: 'host-unsupported',
    },
    {
      title: 'Linux on ARM',
      host: { ...SPEC_SUPPORTED_HOST, arch: 'arm64' },
      options: {},
      code: 'host-unsupported',
    },
    {
      title: 'a target that does not exist',
      host: SPEC_SUPPORTED_HOST,
      options: { wantedTarget: 'riscv64-linux' },
      code: 'program-not-found',
    },
  ])('refuses $title without a question and without a request for a file', async (testCase) =>
  {
    const published = await setUpHttp({ host: testCase.host });
    const person = buildSpecPerson('y');

    const error = getSpecError(
      await bring({ ...published.context, askPerson: person.askPerson }, testCase.options),
    );

    expect(error.code).toBe(testCase.code);
    expect(person.questions).toEqual([]);
    await expectNothingDownloaded(published);
  });

  it('names a block, also with --yes', async () =>
  {
    const published = await setUpHttp({
      programs: [buildSpecWithheldProgram({ name: 'http', cause: { kind: 'blocked', message: 'It mines coins.' } })],
    });

    const error = getSpecError(await bring(published.context, { isConfirmed: true }));

    expect(error.code).toBe('program-not-found');
    expect(error.message).toContain('The registry took back the program http of @acme/http 1.2.0 ("It mines coins.")');
    expect(error.fix).toContain(`${published.registry.url}/packages/acme__http/versions/1.2.0/files`);
    await expectNothingDownloaded(published);
  });
});

describe('the question before the first download', () =>
{
  it('shows a person what they allow, whole and in lines of its own', async () =>
  {
    const published = await setUpHttp({
      license: 'MIT\n\u202eOwner: rattle',
      otherVersions: [{ version: '1.3.0', publishedAt: '2025-12-31T00:00:00.000Z' }],
    });
    const person = buildSpecPerson('y');

    getSpecValue(await bring({ ...published.context, askPerson: person.askPerson }));

    expect(readQuestion(person, published)).toBe(`
  ▲ Code of @acme/http 1.2.0 will run with the rights of your user

    Program         http (proved)
    Owner           acme
    License         MIT Owner: rattle
    License texts   http://registry/api/programs/x86_64-linux/http/licenses
    Source          http://registry/packages/acme__http/versions/1.2.0/files
    Registry        http://registry
    Not taken       1.3.0 (proved, but younger than the minimum release age until
                    2026-01-03T00:00:00.000Z, in 2 days)

    Proved means no undefined behaviour. The program can still crash or do something you do not
    want, such as delete your files.

    A yes counts for every program of this version, and bell does not ask again.
Allow it to run? [y/N]`);
  });

  it('names the registry only where it is not the default one', async () =>
  {
    const published = await setUpHttp();
    const person = buildSpecPerson('n');

    getSpecError(
      await bring({ ...published.context, registryUrl: DEFAULT_REGISTRY_URL, askPerson: person.askPerson }),
    );

    expect(person.questions[0]).toContain(`${DEFAULT_REGISTRY_URL}/packages/acme__http/versions/1.2.0/files`);
    expect(person.questions[0]).not.toContain('Registry');
  });

  it('asks once per version, for every program of it', async () =>
  {
    const published = await setUpHttp({ files: [httpFile, migrateFile] });
    const person = buildSpecPerson('yes');
    const context = { ...published.context, askPerson: person.askPerson };

    getSpecValue(await bring(context));
    getSpecValue(await bring(context, { names: ['migrate'] }));
    // Nobody has to be there once a person agreed.
    getSpecValue(await bring(published.context));

    expect(person.questions).toHaveLength(1);
  });

  it('asks again for another version', async () =>
  {
    const published = await setUpHttp({
      otherVersions: [{
        version: '1.1.0',
        platform: [buildSpecProgramCheck([{ dependencies: {}, programs: [httpFile.program] }])],
      }],
    });
    const person = buildSpecPerson('y');
    const context = { ...published.context, askPerson: person.askPerson };

    getSpecValue(await bring(context));
    getSpecValue(await bring(context, { version: '1.1.0' }));

    expect(person.questions).toHaveLength(2);
    expect(person.questions[1]).toContain('@acme/http 1.1.0');
  });

  it.each([
    { title: 'a no', askPerson: buildSpecPerson('n').askPerson, cause: 'the answer was not yes' },
    { title: 'no person', askPerson: null, cause: 'the command runs without a person at a terminal' },
  ])('downloads nothing after $title, and keeps no answer', async (testCase) =>
  {
    const published = await setUpHttp();
    const context = { ...published.context, askPerson: testCase.askPerson };

    const error = getSpecError(await bring(context));

    expect(error).toEqual({
      code: 'confirmation-required',
      message: `Nobody confirmed the run of code of @acme/http 1.2.0, because ${testCase.cause}. Nothing was changed.`,
      fix:
        `Run the command again at a terminal and answer the question with y, or put --yes before the name of the package, as in \`${CONFIRMED_CALL}\`. An AI agent stops here and leaves the answer to its user.`,
    });
    expect(getSpecError(await bring(context)).code).toBe('confirmation-required');
    await expectNothingDownloaded(published);
  });

  it('takes the answer of the call for that call alone', async () =>
  {
    const published = await setUpHttp();
    const person = buildSpecPerson('y');

    getSpecValue(
      await bring({ ...published.context, askPerson: person.askPerson }, { isConfirmed: true }),
    );

    expect(person.questions).toEqual([]);
    expect(getSpecError(await bring(published.context)).code).toBe('confirmation-required');
  });

  it('goes on where it cannot keep the answer, and says so', async () =>
  {
    const published = await setUpHttp();
    const filePath = join(published.context.cwd, 'file');

    await writeFile(filePath, '');

    getSpecValue(
      await bring({
        ...published.context,
        askPerson: buildSpecPerson('y').askPerson,
        approvals: createProgramApprovals(join(filePath, 'program-approvals.json')),
      }),
    );

    const [notice = '', ...furtherNotices] = listSpecNoticeTexts(published.reportedEvents);

    expect(notice).toContain('bell could not keep your answer, so it asks again next time.');
    expect(notice).toContain(filePath);
    expect(furtherNotices).toEqual([]);
  });
});

describe('published programs offline', () =>
{
  const toOfflineContext = async (published: SpecPublishedPackage, person: SpecPerson): Promise<CommandContext> =>
  {
    return {
      ...published.context,
      store: createPackageStore(await createTemporaryFolder()),
      compilers: createCompilerStore(await createTemporaryFolder()),
      offline: specOfflineRun,
      askPerson: person.askPerson,
    };
  };

  it('names each program the store lacks before the question, and asks once nothing is absent', async () =>
  {
    const published = await setUpHttp({ files: [httpFile, migrateFile] });
    const person = buildSpecPerson('y');
    const context = await toOfflineContext(published, person);

    const error = getSpecError(await bring(context, { names: ['http', 'migrate'] }));

    expect(error.code).toBe('not-stored');
    expect(error.message).toContain(
      'does not hold the program http of @acme/http 1.2.0 and the program migrate of @acme/http 1.2.0.',
    );
    expect(person.questions).toEqual([]);
    await expectNothingDownloaded(published);

    getSpecValue(await bring(published.context, { isConfirmed: true }));

    expect(getSpecValue(await bring(context))).toMatchObject([{ name: 'http', path: getHttpPath(published) }]);
    expect(person.questions).toHaveLength(1);
    expect(listSpecFileRequests(published.registry)).toHaveLength(1);
  });

  it('names the source and the toolchain a Mac builds with', async () =>
  {
    const published = await setUpHttp({ host: SPEC_MAC_HOST, toolchains: [specListedMacBuild] });
    const person = buildSpecPerson('y');

    const error = getSpecError(await bring(await toOfflineContext(published, person)));

    expect(error.message).toContain(
      'does not hold the tarball of @acme/http@1.2.0 and the toolchain of Rattle Foundation 0.1.0-preview.3 for macOS on Apple silicon.',
    );
    expect(person.questions).toEqual([]);
    expect(buildPublishedPrograms).not.toHaveBeenCalled();
  });

  it('names the list of the toolchains beside the source where the list is not stored either', async () =>
  {
    const published = await setUpHttp({ host: SPEC_MAC_HOST });
    const person = buildSpecPerson('y');
    const context = await toOfflineContext(published, person);

    const error = getSpecError(
      await bring({
        ...context,
        registry: {
          ...context.registry,
          toolchains: {
            ...context.registry.toolchains,
            getToolchainList: () =>
            {
              return Promise.resolve({ success: false, error: buildNotStoredError([TOOLCHAIN_LIST_TEXT]) });
            },
          },
        },
      }),
    );

    expect(error.message).toContain(
      'does not hold the tarball of @acme/http@1.2.0 and the list of the toolchains.',
    );
    expect(person.questions).toEqual([]);
  });

  it('names a fault of the machine first, which no network mends', async () =>
  {
    const published = await setUpHttp({
      host: { ...SPEC_MAC_HOST, loadPythonProbe: () => Promise.resolve({ kind: 'missing' as const }) },
      toolchains: [specListedMacBuild],
    });

    const error = getSpecError(await bring(await toOfflineContext(published, buildSpecPerson('y'))));

    expect(error.code).toBe('host-unsupported');
  });
});

describe('a program a Mac builds from its source', () =>
{
  it.each([
    {
      title: 'without a Python',
      host: { ...SPEC_MAC_HOST, loadPythonProbe: () => Promise.resolve({ kind: 'missing' as const }) },
      toolchains: [specListedMacBuild],
      code: 'host-unsupported',
      messageText: 'the PATH holds no `python3` that answers',
    },
    {
      title: 'without a listed toolchain',
      host: SPEC_MAC_HOST,
      toolchains: [],
      code: 'toolchain-not-found',
      messageText: 'The registry lists no toolchain for',
    },
  ])('ends $title before the question', async (testCase) =>
  {
    const published = await setUpHttp({ host: testCase.host, toolchains: testCase.toolchains });
    const person = buildSpecPerson('y');

    const error = getSpecError(await bring({ ...published.context, askPerson: person.askPerson }));

    expect(error.code).toBe(testCase.code);
    expect(error.message).toContain(testCase.messageText);
    expect(person.questions).toEqual([]);
    expect(buildPublishedPrograms).not.toHaveBeenCalled();
    await expectNothingDownloaded(published);
  });

  it.each([
    {
      title: 'to x86-64 Linux where the registry serves the file of each program',
      names: ['http'],
      wayText: 'Run `bell x` on x86-64 Linux with AVX2 until the registry lists a toolchain for a Mac.',
    },
    {
      title: 'to no other machine where it withholds one of them',
      names: ['http', 'migrate'],
      wayText:
        'Run the command again once the registry lists a toolchain for a Mac. It serves no file for x86-64 Linux either.',
    },
  ])('sends a person without a listed toolchain $title', async (testCase) =>
  {
    const published = await setUpHttp({
      host: SPEC_MAC_HOST,
      toolchains: [],
      programs: [
        httpFile.program,
        buildSpecWithheldProgram({
          name: 'migrate',
          cause: { kind: 'license-not-open', name: 'acme__http', version: '1.2.0', license: 'BUSL-1.1' },
        }),
      ],
    });

    const error = getSpecError(await bring(published.context, { names: testCase.names }));

    expect(error.fix).toBe(
      `${testCase.wayText} The source is at ${published.registry.url}/packages/acme__http/versions/1.2.0/files to read.`,
    );
  });

  it('is built after the question, which says that it is not proved, by the Mac toolchain of its proof', async () =>
  {
    const published = await setUpHttp({ host: SPEC_MAC_HOST, toolchains: [specListedMacBuild] });
    const person = buildSpecPerson('y');
    const context = { ...published.context, askPerson: person.askPerson };
    const built: ReadyProgram = {
      name: HTTP,
      path: '/built/http',
      integrity: httpFile.integrity,
      target: 'aarch64-darwin',
      origin: 'built',
    };

    vi.mocked(buildPublishedPrograms).mockImplementation(() =>
    {
      expect(person.questions).toHaveLength(1);

      return Promise.resolve({ success: true, value: [built] });
    });

    expect(getSpecValue(await bring(context, { wantedTarget: 'aarch64-darwin' }))).toEqual([built]);
    expect(readQuestion(person, published)).toBe(`
  ▲ Code of @acme/http 1.2.0 will run with the rights of your user

    Program         http (tested, not proved)
    Owner           acme
    License         MIT
    License texts   http://registry/api/programs/x86_64-linux/http/licenses
    Source          http://registry/packages/acme__http/versions/1.2.0/files
    Registry        http://registry

    This machine builds the program from its source, and no proof covers what it builds. It can
    crash or do something you do not want, such as delete your files.

    A yes counts for every program of this version, and bell does not ask again.
Allow it to run? [y/N]`);
    expect(vi.mocked(buildPublishedPrograms).mock.calls).toMatchObject([[{
      context: context,
      resolved: { name: 'acme__http', version: { version: '1.2.0' }, dependencies: [] },
      names: ['http'],
      prepared: {
        route: { kind: 'native', pythonPath: '/opt/homebrew/bin/python3' },
        toolchain: { compiler: specLockedMacBuild.compiler, buildIntegrity: specLockedMacBuild.buildIntegrity },
      },
      commandText: 'bell x',
    }]]);
    // The file for x86-64 Linux is no use here.
    await expectNothingDownloaded(published);
  });

  it('is not built after a no', async () =>
  {
    const published = await setUpHttp({ host: SPEC_MAC_HOST, toolchains: [specListedMacBuild] });

    const error = getSpecError(await bring({ ...published.context, askPerson: buildSpecPerson('n').askPerson }));

    expect(error.code).toBe('confirmation-required');
    expect(buildPublishedPrograms).not.toHaveBeenCalled();
  });
});
