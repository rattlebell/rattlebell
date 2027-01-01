import type { SpecRegistry, SpecRequest } from '@rattlebell/child-process/spec-registry.fixtures';
import type { CommandOptions } from '@rattlebell/contract/commands';
import type { ListedToolchain } from '@rattlebell/contract/listed-toolchains';
import type { PackageVersion } from '@rattlebell/contract/package-document';
import type { SpecPackageVersionParams, SpecProgramSet } from '@rattlebell/contract/package-document.fixtures';
import type { Integrity } from '@rattlebell/contract/versions';
import type { RequestListener } from 'node:http';

import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import { computeIntegrity } from '@rattlebell/archive/integrity';
import { answerBytes, answerJson, startSpecRegistry } from '@rattlebell/child-process/spec-registry.fixtures';
import { commandCatalogue } from '@rattlebell/contract/commands';
import {
  buildSpecPackageDocumentFromVersions,
  buildSpecPackageVersion,
  buildSpecProgramCheck,
  buildSpecServedProgram,
  buildSpecVersionAdvisory,
} from '@rattlebell/contract/package-document.fixtures';
import { buildTarballPath } from '@rattlebell/contract/registry-layout';

import type { CommandContext, CommandEvent } from '../command.ts';
import type { SpecDocker } from './docker.ts';
import type { SpecRelease } from './tarballs.ts';

import { createKeptPrograms, KEPT_PROGRAMS_FOLDER_NAME } from '../lib/kept-programs.ts';
import { createProgramApprovals, PROGRAM_APPROVALS_FILE_NAME } from '../lib/program-approvals.ts';
import { createProgramStore, PROGRAMS_FOLDER_NAME } from '../lib/program-store.ts';
import { buildSpecCommandContextFromFetch } from './command-context.ts';
import { createSpecDocker } from './docker.ts';
import { buildSpecReleaseTarball } from './tarballs.ts';
import { createTemporaryFolder } from './temporary-folder.ts';

export const SPEC_DOCUMENT_PATH = '/api/v1/packages/acme__http/document';

export type SpecProgramFile = {
  program: ReturnType<typeof buildSpecServedProgram>;
  integrity: Integrity;
  bytes: Buffer;
};

// The text as the file of a program for x86-64 Linux, listed with its own size and hash.
export const buildSpecProgramFile = (name: string, text: string): SpecProgramFile =>
{
  const bytes = Buffer.from(text);
  const integrity = computeIntegrity(bytes);

  return {
    program: buildSpecServedProgram({ name: name, integrity: integrity, sizeBytes: bytes.length }),
    integrity: integrity,
    bytes: bytes,
  };
};

const answerProgramFiles = (files: SpecProgramFile[]): Record<string, RequestListener> =>
{
  return Object.fromEntries(files.map((file) => [file.program.path, answerBytes(file.bytes)]));
};

export const SPEC_PACKAGE_VERSION = {
  name: 'acme__http',
  version: '1.2.0',
  integrity: `sha256-${'A'.repeat(43)}=`,
  publishedAt: '2025-12-01T00:00:00.000Z',
} as const satisfies SpecPackageVersionParams;

// Of a version below the minimum release age at the time of the spec context.
export const SPEC_YOUNG_FIELDS = { publishedAt: '2025-12-31T21:00:00.000Z' };

export const SPEC_YANK = { yankedAt: '2025-12-31T00:00:00.000Z', message: 'It leaks.' };

// Each as SPEC_PACKAGE_VERSION but for what it states.
type SpecOtherVersion = Partial<SpecPackageVersionParams> & Pick<SpecPackageVersionParams, 'version'>;

const answerDocument = (name: string, versions: PackageVersion[]): RequestListener =>
{
  const document = buildSpecPackageDocumentFromVersions({ name: name, versions: versions });

  // The document of a spec holds null where this bell knows no cause, and the registry names one all the same.
  return answerJson(200, JSON.stringify(document).replaceAll('"cause":null', '"cause":{"kind":"quarantined"}'));
};

// The answers of the registry for a further package.
export const answerSpecPackage = (name: string, versions: SpecOtherVersion[]): Record<string, RequestListener> =>
{
  const packageVersions = versions.map((version) =>
  {
    return buildSpecPackageVersion({ ...SPEC_PACKAGE_VERSION, name: name, ...version });
  });

  return { [`/api/v1/packages/${name}/document`]: answerDocument(name, packageVersions) };
};

// The answers of the registry for a library with these releases: its document, and the tarball of each.
export const answerSpecReleases = (name: string, releases: SpecRelease[]): Record<string, RequestListener> =>
{
  const published = releases.map((release) =>
  {
    const tarball = buildSpecReleaseTarball(name, release);

    return {
      version: { ...release, integrity: tarball.version.integrity },
      tarballPath: buildTarballPath(tarball.version.name, tarball.version.version),
      tarballAnswer: answerBytes(tarball.bytes),
    };
  });

  return {
    ...answerSpecPackage(name, published.map((release) => release.version)),
    ...Object.fromEntries(published.map((release) => [release.tarballPath, release.tarballAnswer])),
  };
};

type SpecPublishedContent = {
  // Each served at the path of its program.
  files: SpecProgramFile[];
  // Left out, those of the files.
  programs?: SpecProgramSet['programs'];
  // Of 1.2.0, in the place of what it has else.
  versionFields?: Partial<SpecPackageVersionParams>;
  // Of further paths, or in the place of an answer the registry has for a path.
  answers?: Record<string, RequestListener>;
  // Of the tarball among the answers; left out, one no spec serves.
  tarballIntegrity?: Integrity;
  // The further versions of the package.
  otherVersions?: SpecOtherVersion[];
  license?: string;
  toolchains?: ListedToolchain[];
};

const answerPublishedContent = (content: SpecPublishedContent): Record<string, RequestListener> =>
{
  const programs = content.programs ?? content.files.map((file) => file.program);
  const version = buildSpecPackageVersion({
    ...SPEC_PACKAGE_VERSION,
    integrity: content.tarballIntegrity ?? SPEC_PACKAGE_VERSION.integrity,
    platform: [buildSpecProgramCheck([{ dependencies: {}, programs: programs }])],
    ...content.versionFields,
  });

  return {
    [SPEC_DOCUMENT_PATH]: answerDocument(SPEC_PACKAGE_VERSION.name, [
      { ...version, license: content.license ?? version.license },
      ...(content.otherVersions ?? []).map((other) => buildSpecPackageVersion({ ...SPEC_PACKAGE_VERSION, ...other })),
    ]),
    '/api/v1/toolchain-list': answerJson(200, JSON.stringify({ toolchains: content.toolchains ?? [] })),
    ...answerProgramFiles(content.files),
    ...content.answers,
  };
};

// @acme/http 1.2.0 with the program, proved with each of the versions of @acme/io below it.
export const buildSpecContentAboveIo = (file: SpecProgramFile, ioVersions: SpecOtherVersion[]): SpecPublishedContent =>
{
  const programSets = ioVersions.map((ioVersion): SpecProgramSet =>
  {
    return { dependencies: { acme__io: ioVersion.version }, programs: [file.program] };
  });

  return {
    files: [file],
    versionFields: { dependencies: { acme__io: '^1.0.0' }, platform: [buildSpecProgramCheck(programSets)] },
    answers: answerSpecPackage('acme__io', ioVersions),
  };
};

const specAdvisory = buildSpecVersionAdvisory();

// @acme/http 1.2.0 with the program, a young version that closes the advisory of 1.1.0.
export const buildSpecYoungFixContent = (file: SpecProgramFile): SpecPublishedContent =>
{
  return {
    files: [file],
    versionFields: SPEC_YOUNG_FIELDS,
    otherVersions: [{ version: '1.1.0', advisories: [specAdvisory] }],
  };
};

// As a result holds the fix of buildSpecYoungFixContent, and as each text names it.
export const specYoungFix = {
  name: 'acme__http',
  version: '1.2.0',
  ...SPEC_YOUNG_FIELDS,
  ageMs: 10_800_000,
  closedAdvisories: [specAdvisory],
};

export const SPEC_YOUNG_FIX_LINE =
  '@acme/http 1.2.0, published 3 hours ago, closes RATTLEBELL-2026-0001 (high): A crafted path escapes the folder it is joined to.';

// @acme/http 1.2.0 with the program, which an advisory reaches. 1.3.0 closes it and needs a young version of @acme/io.
export const buildSpecWaitingFixContent = (file: SpecProgramFile): SpecPublishedContent =>
{
  return {
    files: [file],
    versionFields: { advisories: [specAdvisory] },
    otherVersions: [{
      version: '1.3.0',
      ...SPEC_YOUNG_FIELDS,
      dependencies: { acme__io: '^1.1.0' },
      platform: [buildSpecProgramCheck([{ dependencies: { acme__io: '1.1.0' }, programs: [file.program] }])],
    }],
    answers: answerSpecPackage('acme__io', [
      { version: '1.0.0' },
      { version: '1.1.0', publishedAt: '2025-12-31T22:00:00.000Z' },
    ]),
  };
};

// The fields of the fix of buildSpecWaitingFixContent a spec compares, and the line of each text.
export const specWaitingFix = {
  name: 'acme__http',
  version: '1.3.0',
  closedAdvisories: [specAdvisory],
  youngVersions: [{ name: 'acme__io', version: '1.1.0', reason: { comesOfAgeAt: '2026-01-03T22:00:00.000Z' } }],
};

export const SPEC_WAITING_FIX_LINE =
  '@acme/http 1.3.0 closes RATTLEBELL-2026-0001 (high). An install takes it together with @acme/io 1.1.0, which is too young, from 2026-01-03T22:00:00.000Z, in 3 days.';

export type SpecPublishedPackage = {
  context: CommandContext;
  registry: SpecRegistry;
  reportedEvents: CommandEvent[];
  // Of the programs in the store.
  programsFolderPath: string;
  // Puts the content in the place of the one before, on the same registry.
  republish: (content: SpecPublishedContent) => void;
};

type SpecPackageSetUp = SpecPublishedContent & {
  host?: CommandContext['host'];
  token?: string;
  env?: Record<string, string>;
};

// A real, empty home for program commands, including those that need no registry.
export const createSpecProgramHome = async (): Promise<{
  programsFolderPath: string;
  options: Pick<CommandContext, 'cwd' | 'programs' | 'approvals' | 'keptPrograms' | 'commandFolderPath'>;
}> =>
{
  const homeFolderPath = await createTemporaryFolder();
  const programsFolderPath = join(homeFolderPath, PROGRAMS_FOLDER_NAME);
  const workingFolderPath = join(homeFolderPath, 'work');

  await mkdir(workingFolderPath);

  return {
    programsFolderPath: programsFolderPath,
    options: {
      cwd: workingFolderPath,
      programs: createProgramStore(programsFolderPath),
      approvals: createProgramApprovals(join(homeFolderPath, PROGRAM_APPROVALS_FILE_NAME)),
      keptPrograms: createKeptPrograms(join(homeFolderPath, KEPT_PROGRAMS_FOLDER_NAME)),
      commandFolderPath: join(homeFolderPath, 'bin'),
    },
  };
};

// The registry with @acme/http 1.2.0 and a bell with an empty home that takes programs from it.
export const setUpSpecPublishedPackage = async (params: SpecPackageSetUp): Promise<SpecPublishedPackage> =>
{
  const registry = await startSpecRegistry(answerPublishedContent(params));
  const home = await createSpecProgramHome();
  const reportedEvents: CommandEvent[] = [];

  return {
    context: buildSpecCommandContextFromFetch({
      ...home.options,
      env: params.env ?? {},
      registryUrl: registry.url,
      fetch: fetch,
      host: params.host,
      token: params.token ?? null,
      report: (event) =>
      {
        reportedEvents.push(event);
      },
    }),
    registry: registry,
    reportedEvents: reportedEvents,
    programsFolderPath: home.programsFolderPath,
    republish: (content) =>
    {
      registry.publish(answerPublishedContent(content));
    },
  };
};

// The same on a machine whose `docker` runs the script, as createSpecDocker describes it.
export const setUpSpecDockerPackage = async (
  params: Omit<SpecPackageSetUp, 'env'> & { dockerScript: string; },
): Promise<SpecPublishedPackage & Pick<SpecDocker, 'callsPath'>> =>
{
  const docker = await createSpecDocker(params.dockerScript);
  const published = await setUpSpecPublishedPackage({
    ...params,
    env: { PATH: `${docker.folderPath}:/usr/bin:/bin` },
  });

  return { ...published, callsPath: docker.callsPath };
};

// Every option a call with a package name can take beside --allow-young. --from takes the place of the name.
export const listSpecOptionWords = (commandName: 'x' | 'add -g'): string[] =>
{
  const options: CommandOptions = commandCatalogue[commandName].options;

  return Object.entries(options)
    .filter(([name]) => name !== 'global' && name !== 'allow-young' && name !== 'from')
    .flatMap(([name, option]) =>
    {
      // The compiler folder of bell x goes with this target alone.
      const value = name === 'target' ? 'aarch64-darwin' : `any-${name}`;

      return option.type === 'string' ? [`--${name}`, value] : [`--${name}`];
    });
};

// The requests for the file of a program, which come after the question alone.
export const listSpecFileRequests = (registry: SpecRegistry): SpecRequest[] =>
{
  return registry.requests.filter((request) => request.path.startsWith('/api/programs/'));
};
