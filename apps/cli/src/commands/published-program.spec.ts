import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';

import {
  answerBytes,
  answerJson,
  answerRedirect,
  startSpecRegistry,
} from '@rattlebell/child-process/spec-registry.fixtures';
import { DEFAULT_REGISTRY_URL } from '@rattlebell/contract/commands';
import { packageNameSchema, programNameSchema } from '@rattlebell/contract/names';
import {
  buildSpecPackageDocumentFromVersions,
  buildSpecPackageVersion,
  buildSpecProgramCheck,
  buildSpecWithheldProgram,
} from '@rattlebell/contract/package-document.fixtures';
import { integrityToHexDigest, versionSchema } from '@rattlebell/contract/versions';
import { buildCandidateContext } from '@rattlebell/resolver/version-refusals';

import type { CommandContext } from '../command.ts';
import type { ReadyProgram } from '../resolve/published-program.ts';
import type { SpecPerson } from '../testing/command-context.ts';
import type { SpecPublishedPackage } from '../testing/published-programs.ts';

import { buildNotStoredError, TOOLCHAIN_LIST_TEXT } from '../lib/offline.ts';
import { createProgramApprovals } from '../lib/program-approvals.ts';
import { createPackageStore } from '../lib/store.ts';
import { createOtherWaySearch } from '../resolve/published-program.ts';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { startSpecBell } from '../testing/bell-run.ts';
import {
  buildSpecPerson,
  listSpecNoticeTexts,
  SPEC_CONTAINER_HOST,
  SPEC_MAC_HOST,
  SPEC_SUPPORTED_HOST,
  SPEC_WINDOWS_HOST,
} from '../testing/command-context.ts';
import { specListedMacBuild, specLockedMacBuild } from '../testing/compiler-release.ts';
import { specOfflineRun } from '../testing/offline-run.ts';
import { loadPermissionBits } from '../testing/permission-bits.ts';
import {
  buildSpecMemberDocumentPath,
  findSpecSecretPaths,
  findSpecSecrets,
  signSpecProgram,
  SPEC_LOGIN_TOKEN,
  SPEC_MEMBER_SCOPES_PATH,
} from '../testing/private-packages.ts';
import {
  answerSpecPackage,
  buildSpecProgramFile,
  buildSpecWaitingFixContent,
  buildSpecYoungFixContent,
  listSpecFileRequests,
  setUpSpecDockerPackage,
  setUpSpecPublishedPackage,
  SPEC_DOCUMENT_PATH,
  SPEC_PACKAGE_VERSION,
  SPEC_YOUNG_FIELDS,
} from '../testing/published-programs.ts';
import { createTemporaryCompilerStore } from '../testing/temporary-compiler-store.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { buildRecordedTerminalOutput } from '../testing/terminal-output.ts';
import { buildPublishedPrograms } from '../toolchain/published-build.ts';
import { commands } from './index.ts';
import { buildRunDocumentLoader } from './install.ts';
import { bringPublishedPrograms, loadPublishedPackage, loadRunMachine } from './published-program.ts';

vi.mock('../toolchain/published-build.ts', async (importOriginal) =>
{
  return { ...await importOriginal<object>(), buildPublishedPrograms: vi.fn() };
});

const TOKEN = 'bell_cli_spec';
const CONFIRMED_CALL = 'bell x --bin http --yes @acme/http@1.2.0';
const HTTP = programNameSchema.parse('http');

const httpFile = buildSpecProgramFile('http', '#!/bin/sh\necho http\n');
const migrateFile = buildSpecProgramFile('migrate', '#!/bin/sh\necho migrate\n');

const builtHttp: ReadyProgram = {
  name: HTTP,
  path: '/built/http',
  integrity: httpFile.integrity,
  target: 'aarch64-darwin',
  origin: 'built',
};

const MAC_TARGET = { wantedTarget: 'aarch64-darwin' };

type BringOptions = {
  names?: string[];
  version?: string;
  wantedTarget?: string;
  isConfirmed?: boolean;
  isYoungTaken?: boolean;
};

const bring = async (context: CommandContext, options: BringOptions = {}): Promise<BellResult<ReadyProgram[]>> =>
{
  const machine = await loadRunMachine(context);
  const loaded = await loadPublishedPackage({
    context: context,
    machine: machine,
    candidateContext: buildCandidateContext({
      now: context.now(),
      young: { kind: options.isYoungTaken === true ? 'take' : 'wait' },
    }),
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
    isVersionKept: false,
    commandText: 'bell x',
    confirmedCallText: CONFIRMED_CALL,
    findOtherWay: createOtherWaySearch({
      resolved: loaded.value.resolved,
      machine: machine,
      formatRunCall: (name) => `bell x --bin ${name} @acme/http`,
    }),
  });
};

const setUpHttp = (
  params: Partial<Parameters<typeof setUpSpecPublishedPackage>[0]> = {},
): Promise<SpecPublishedPackage> =>
{
  return setUpSpecPublishedPackage({ files: [httpFile], ...params });
};

// On a Mac whose Docker holds the image.
const dockerHttp = { files: [httpFile], host: SPEC_MAC_HOST, dockerScript: 'exit 0' };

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

  it('answers no program for no name, and asks nothing', async () =>
  {
    const published = await setUpHttp();

    expect(getSpecValue(await bring(published.context, { names: [] }))).toEqual([]);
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
      { path: SPEC_MEMBER_SCOPES_PATH, authorization: `Bearer ${TOKEN}` },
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

  it('downloads the program of a private package at a fresh signed path, and writes no signature', async () =>
  {
    const signedProgram = signSpecProgram(httpFile.program);
    const document = buildSpecPackageDocumentFromVersions({
      name: 'acme__http',
      versions: [
        buildSpecPackageVersion({
          ...SPEC_PACKAGE_VERSION,
          platform: [buildSpecProgramCheck([{ dependencies: {}, programs: [signedProgram] }])],
        }),
      ],
    });
    const memberDocumentPath = buildSpecMemberDocumentPath('acme__http');
    const published = await setUpHttp({
      token: SPEC_LOGIN_TOKEN,
      answers: {
        [SPEC_MEMBER_SCOPES_PATH]: answerJson(200, JSON.stringify({ scopes: [{ scope: 'acme' }] })),
        [memberDocumentPath]: answerJson(200, JSON.stringify(document)),
        [signedProgram.path]: answerBytes(httpFile.bytes),
      },
    });

    const ready = getSpecValue(await bring(published.context, { isConfirmed: true }));

    expect(ready).toMatchObject([{ path: getHttpPath(published), origin: 'proved' }]);
    expect(published.registry.requests).toEqual([
      { path: SPEC_MEMBER_SCOPES_PATH, authorization: `Bearer ${SPEC_LOGIN_TOKEN}` },
      { path: memberDocumentPath, authorization: `Bearer ${SPEC_LOGIN_TOKEN}` },
      { path: memberDocumentPath, authorization: `Bearer ${SPEC_LOGIN_TOKEN}` },
      { path: signedProgram.path, authorization: null },
    ]);
    expect(findSpecSecrets(JSON.stringify([ready, published.reportedEvents]))).toEqual([]);
    expect(await findSpecSecretPaths(join(published.programsFolderPath, '..'))).toEqual([]);

    if (process.platform !== 'win32')
    {
      expect(await loadPermissionBits(published.programsFolderPath)).toBe(0o700);
    }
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
      title: 'Linux on ARM without Docker',
      host: { ...SPEC_SUPPORTED_HOST, arch: 'arm64' },
      options: {},
      code: 'docker-not-found',
    },
    {
      title: 'a Mac without Docker, also with --yes',
      host: SPEC_CONTAINER_HOST,
      options: { isConfirmed: true },
      code: 'docker-not-found',
    },
    {
      title: 'Windows on x86-64 without Docker',
      host: SPEC_WINDOWS_HOST,
      options: {},
      code: 'docker-not-found',
    },
    {
      title: 'Windows on ARM',
      host: { ...SPEC_WINDOWS_HOST, arch: 'arm64' },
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
    const published = await setUpHttp({ host: testCase.host, env: { PATH: '/nowhere' } });
    const person = buildSpecPerson('y');

    const error = getSpecError(
      await bring({ ...published.context, askPerson: person.askPerson }, testCase.options),
    );

    expect(error.code).toBe(testCase.code);
    expect(person.questions).toEqual([]);
    await expectNothingDownloaded(published);
  });

  it('refuses a stopped Docker without a question and without a request for a file', async () =>
  {
    const published = await setUpSpecDockerPackage({ ...dockerHttp, dockerScript: 'kill -KILL $$' });
    const person = buildSpecPerson('y');

    const error = getSpecError(await bring({ ...published.context, askPerson: person.askPerson }));

    expect(error.code).toBe('docker-not-running');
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
    Published       31 days ago
    Owner           acme
    License         MIT Owner: rattle
    License texts   http://registry/api/programs/x86_64-linux/http/licenses
    Source          http://registry/packages/acme__http/versions/1.2.0/files
    Registry        http://registry
    Not taken       1.3.0 (proved, but younger than the minimum release age until
                    2026-01-03T00:00:00.000Z, in 2 days)

    Proved means no undefined behaviour. The program can still crash or do something you do not
    want, such as delete your files.

    A yes counts for every program of this version as the registry lists them now. bell asks again
    only when their files change.
Allow it to run? [y/N]`);
  });

  it('names no address of the license texts where the program may be private, since only a signature opens it', async () =>
  {
    const published = await setUpHttp();
    const person = buildSpecPerson('y');

    getSpecValue(
      await bring({
        ...published.context,
        registryReading: { ...published.context.registryReading, canBePrivate: () => true },
        askPerson: person.askPerson,
      }),
    );

    const question = readQuestion(person, published);

    expect(question).toContain(`
    License     MIT
    Source      http://registry/packages/acme__http/versions/1.2.0/files
`);
    expect(question).not.toContain('/licenses');
  });

  it('shows the age of a young version and of the young ones below it', async () =>
  {
    const ioVersion = { version: '1.0.0', publishedAt: '2025-12-31T22:00:00.000Z' };
    const published = await setUpHttp({
      versionFields: {
        ...SPEC_YOUNG_FIELDS,
        dependencies: { acme__io: '^1.0.0' },
        platform: [buildSpecProgramCheck([{ dependencies: { acme__io: '1.0.0' }, programs: [httpFile.program] }])],
      },
      answers: answerSpecPackage('acme__io', [ioVersion]),
    });
    const person = buildSpecPerson('y');

    getSpecValue(await bring({ ...published.context, askPerson: person.askPerson }, { isYoungTaken: true }));

    expect(readQuestion(person, published)).toContain(`
    Program         http (proved)
    Published       3 hours ago, less than the 72 hours bell waits for by default
    Young below     @acme/io 1.0.0 (published 2 hours ago)
    Owner           acme
`);
  });

  it.each([
    {
      title: 'a young fix',
      content: buildSpecYoungFixContent(httpFile),
      facts: `
    Published       3 hours ago, less than the 72 hours bell waits for by default
    Young fix       @acme/http 1.2.0, published 3 hours ago, closes RATTLEBELL-2026-0001 (high): A
                    crafted path escapes the folder it is joined to.
    Owner           acme
`,
      notice: `
  ▲ Skips the minimum release age: @acme/http 1.2.0, published 3 hours ago, closes
    RATTLEBELL-2026-0001 (high): A crafted path escapes the folder it is joined to.
`,
    },
    {
      title: 'a fix that waits',
      content: buildSpecWaitingFixContent(httpFile),
      facts: `
    Published       31 days ago
    Waiting fix     @acme/http 1.3.0 closes RATTLEBELL-2026-0001 (high). An install takes it
                    together with @acme/io 1.1.0, which is too young, from
                    2026-01-03T22:00:00.000Z, in 3 days.
    Owner           acme
`,
      notice: `
  ▲ Waits for the minimum release age: @acme/http 1.3.0 closes RATTLEBELL-2026-0001 (high). An
    install takes it together with @acme/io 1.1.0, which is too young, from
    2026-01-03T22:00:00.000Z, in 3 days.
`,
    },
  ])('names $title, and one notice does for a person at a terminal', async ({ content, facts, notice }) =>
  {
    const published = await setUpSpecPublishedPackage(content);
    const person = buildSpecPerson('y');

    getSpecValue(await bring({ ...published.context, askPerson: person.askPerson }));

    expect(readQuestion(person, published)).toContain(facts);

    const recorded = buildRecordedTerminalOutput();

    await startSpecBell({
      argv: ['x', '@acme/http'],
      commandEntries: commands,
      output: recorded.output,
      screens: { stdout: null, stderr: { getColumns: () => 100, hasColors: false } },
      buildContext: ({ report }) =>
      {
        return Promise.resolve({ success: true, value: { ...published.context, report: report, askPerson: null } });
      },
    });

    expect(recorded.stderr.join('')).toContain(notice);
  });

  it.each([
    { title: 'now', publishedAt: '2026-01-01T00:00:00.000Z' },
    { title: 'ahead of the clock of this machine', publishedAt: '2026-01-01T05:00:00.000Z' },
  ])('says no time to come of a version published $title', async (testCase) =>
  {
    const published = await setUpHttp({ versionFields: { publishedAt: testCase.publishedAt } });
    const person = buildSpecPerson('y');

    getSpecValue(await bring({ ...published.context, askPerson: person.askPerson }, { isYoungTaken: true }));

    expect(readQuestion(person, published)).toContain('Published       1 minute ago, less than the 72 hours');
  });

  it('says that the program runs in Docker, and what it reaches there', async () =>
  {
    const published = await setUpSpecDockerPackage(dockerHttp);
    const person = buildSpecPerson('y');

    getSpecValue(await bring({ ...published.context, askPerson: person.askPerson }));

    expect(readQuestion(person, published)).toBe(`
  ▲ Code of @acme/http 1.2.0 will run in Docker

    Program         http (proved)
    Published       31 days ago
    Owner           acme
    License         MIT
    License texts   http://registry/api/programs/x86_64-linux/http/licenses
    Source          http://registry/packages/acme__http/versions/1.2.0/files
    Registry        http://registry

    Proved means no undefined behaviour. The program can still crash or do something you do not
    want, such as delete your files.

    In Docker the program reaches the current folder, which it can change, the variables of your
    shell without those of bell, and the network with the services of this machine. It reaches
    nothing else of this machine.

    A yes counts for every program of this version in Docker as the registry lists them now. bell
    asks again there only when their files change. It asks before one runs with the rights of your
    user.
Allow it to run? [y/N]`);
  });

  it('counts a yes for Docker there alone, and one for the rights of the user in Docker too', async () =>
  {
    const native = await setUpSpecDockerPackage({ ...dockerHttp, toolchains: [specListedMacBuild] });
    const container = await setUpSpecDockerPackage({ ...dockerHttp, toolchains: [specListedMacBuild] });
    const countQuestions = async (
      published: SpecPublishedPackage,
      wantedTargets: string[],
    ): Promise<number[]> =>
    {
      const person = buildSpecPerson('y');
      const counts: number[] = [];

      for (const wantedTarget of wantedTargets)
      {
        getSpecValue(
          await bring({ ...published.context, askPerson: person.askPerson }, { wantedTarget: wantedTarget }),
        );
        counts.push(person.questions.length);
      }

      return counts;
    };

    vi.mocked(buildPublishedPrograms).mockResolvedValue({ success: true, value: [builtHttp] });

    expect(await countQuestions(container, ['x86_64-linux', 'x86_64-linux', 'aarch64-darwin', 'aarch64-darwin']))
      .toEqual([1, 1, 2, 2]);
    expect(await countQuestions(native, ['aarch64-darwin', 'x86_64-linux'])).toEqual([1, 1]);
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

  it('asks again once the registry lists another file for the version, and says that the files changed', async () =>
  {
    const published = await setUpHttp();
    const person = buildSpecPerson('y');
    const context = { ...published.context, askPerson: person.askPerson };
    const laterFile = buildSpecProgramFile('http', '#!/bin/sh\necho http with a newer version below\n');

    getSpecValue(await bring(context));
    published.republish({ files: [laterFile] });

    // Nobody is there to answer for the new file.
    expect(getSpecError(await bring(published.context)).code).toBe('confirmation-required');
    expect(listSpecFileRequests(published.registry)).toHaveLength(1);

    const [program] = getSpecValue(await bring(context));

    expect(program?.integrity).toBe(laterFile.integrity);
    expect(person.questions).toHaveLength(2);
    expect(person.questions[0]).not.toContain('changed since you agreed');
    expect(person.questions[1]).toContain(
      'The program files of this version changed since you agreed to run it: the registry lists other',
    );

    // Both files had a yes by now.
    getSpecValue(await bring(published.context));
    published.republish({ files: [httpFile] });
    getSpecValue(await bring(published.context));

    expect(person.questions).toHaveLength(2);
  });

  it('asks again for a build once a source it takes is another one', async () =>
  {
    const published = await setUpSpecDockerPackage({ ...dockerHttp, toolchains: [specListedMacBuild] });
    const person = buildSpecPerson('y');
    const context = { ...published.context, askPerson: person.askPerson };

    vi.mocked(buildPublishedPrograms).mockResolvedValue({ success: true, value: [builtHttp] });

    getSpecValue(await bring(context, MAC_TARGET));
    getSpecValue(await bring(published.context, MAC_TARGET));
    published.republish({
      files: [httpFile],
      toolchains: [specListedMacBuild],
      tarballIntegrity: migrateFile.integrity,
    });

    expect(getSpecError(await bring(published.context, MAC_TARGET)).code).toBe('confirmation-required');

    getSpecValue(await bring(context, MAC_TARGET));

    expect(person.questions).toHaveLength(2);
    expect(person.questions[1]).toContain('The program files of this version changed since you agreed to run it');
  });

  it('asks once more for a version an older bell kept the yes of, which names no file', async () =>
  {
    const published = await setUpHttp();
    const person = buildSpecPerson('y');
    const approvalsPath = join(published.programsFolderPath, '..', 'program-approvals.json');

    await writeFile(
      approvalsPath,
      JSON.stringify({
        approvals: [{ registryUrl: published.registry.url, name: 'acme__http', version: '1.2.0' }],
      }),
    );

    expect(getSpecError(await bring(published.context)).code).toBe('confirmation-required');
    await expectNothingDownloaded(published);

    getSpecValue(await bring({ ...published.context, askPerson: person.askPerson }));
    getSpecValue(await bring(published.context));

    expect(person.questions).toHaveLength(1);
    expect(person.questions[0]).toContain('You agreed to this version with an older bell');
    expect(JSON.parse(await readFile(approvalsPath, 'utf8'))).toEqual({
      approvals: [{
        registryUrl: published.registry.url,
        name: 'acme__http',
        version: '1.2.0',
        files: [{ programs: [httpFile.integrity], sources: ['sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='] }],
      }],
      containerApprovals: [],
    });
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
      compilers: await createTemporaryCompilerStore(),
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

  it('names the image a program in Docker needs beside the program, before the question', async () =>
  {
    const published = await setUpSpecDockerPackage({ ...dockerHttp, dockerScript: 'exit 1' });
    const person = buildSpecPerson('y');

    const error = getSpecError(await bring(await toOfflineContext(published, person)));

    expect(error.code).toBe('not-stored');
    expect(error.message).toContain(
      'does not hold the Docker image the Rattle compiler runs in and the program http of @acme/http 1.2.0.',
    );
    expect(person.questions).toEqual([]);
    expect(listSpecNoticeTexts(published.reportedEvents)).toEqual([]);
    await expectNothingDownloaded(published);
  });

  it('names the source and the toolchain a Mac builds with', async () =>
  {
    const published = await setUpHttp({ host: SPEC_MAC_HOST, toolchains: [specListedMacBuild] });
    const person = buildSpecPerson('y');

    const error = getSpecError(await bring(await toOfflineContext(published, person), MAC_TARGET));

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
      }, MAC_TARGET),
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

    const error = getSpecError(await bring(await toOfflineContext(published, buildSpecPerson('y')), MAC_TARGET));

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

    const error = getSpecError(await bring({ ...published.context, askPerson: person.askPerson }, MAC_TARGET));

    expect(error.code).toBe(testCase.code);
    expect(error.message).toContain(testCase.messageText);
    expect(error.fix).toContain('`bell x --bin http @acme/http` runs the proved file of http in Docker.');
    expect(person.questions).toEqual([]);
    expect(buildPublishedPrograms).not.toHaveBeenCalled();
    await expectNothingDownloaded(published);
  });

  it.each([
    {
      title: 'to Docker where the registry serves the file of each program',
      names: ['http'],
      wayText: '`bell x --bin http @acme/http` runs the proved file of http in Docker.',
    },
    {
      title: 'nowhere else where it withholds one of them',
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

    const error = getSpecError(await bring(published.context, { ...MAC_TARGET, names: testCase.names }));

    expect(error.fix).toBe(
      `${testCase.wayText} The source is at ${published.registry.url}/packages/acme__http/versions/1.2.0/files to read.`,
    );
  });

  it('is built after the question, which says that it is not proved, by the Mac toolchain of its proof', async () =>
  {
    const published = await setUpHttp({ host: SPEC_MAC_HOST, toolchains: [specListedMacBuild] });
    const person = buildSpecPerson('y');
    const context = { ...published.context, askPerson: person.askPerson };

    vi.mocked(buildPublishedPrograms).mockImplementation(() =>
    {
      expect(person.questions).toHaveLength(1);

      return Promise.resolve({ success: true, value: [builtHttp] });
    });

    expect(getSpecValue(await bring(context, MAC_TARGET))).toEqual([builtHttp]);
    expect(readQuestion(person, published)).toBe(`
  ▲ Code of @acme/http 1.2.0 will run with the rights of your user

    Program         http (tested, not proved)
    Published       31 days ago
    Owner           acme
    License         MIT
    License texts   http://registry/api/programs/x86_64-linux/http/licenses
    Source          http://registry/packages/acme__http/versions/1.2.0/files
    Registry        http://registry

    This machine builds the program from its source, and no proof covers what it builds. It can
    crash or do something you do not want, such as delete your files.

    A yes counts for every program of this version as the registry lists them now. bell asks again
    only when their files change.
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

    const context = { ...published.context, askPerson: buildSpecPerson('n').askPerson };
    const error = getSpecError(await bring(context, MAC_TARGET));

    expect(error.code).toBe('confirmation-required');
    expect(buildPublishedPrograms).not.toHaveBeenCalled();
  });
});
