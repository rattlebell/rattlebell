import type { ListedToolchain } from '@rattlebell/contract/listed-toolchains';
import type { PackageVersion } from '@rattlebell/contract/package-document';
import type { Integrity } from '@rattlebell/contract/versions';
import type { RequestListener } from 'node:http';

import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import { computeIntegrity } from '@rattlebell/archive/integrity';
import { startLoopbackServer } from '@rattlebell/child-process/loopback-server.fixtures';

import type { CommandContext, CommandEvent } from '../command.ts';
import type { SpecPackageVersionParams, SpecProgramSet } from './package-documents.ts';

import { createKeptPrograms, KEPT_PROGRAMS_FOLDER_NAME } from '../lib/kept-programs.ts';
import { createProgramApprovals, PROGRAM_APPROVALS_FILE_NAME } from '../lib/program-approvals.ts';
import { createProgramStore, PROGRAMS_FOLDER_NAME } from '../lib/program-store.ts';
import { buildSpecCommandContextFromFetch } from './command-context.ts';
import {
  buildSpecPackageDocumentFromVersions,
  buildSpecPackageVersion,
  buildSpecProgramCheck,
  buildSpecServedProgram,
} from './package-documents.ts';
import { createTemporaryFolder } from './temporary-folder.ts';

type SpecRequest = {
  // With its query.
  path: string;
  authorization: string | null;
};

type SpecRegistry = {
  // Without a slash at its end, as bell takes the origin of a registry.
  url: string;
  // In the order they came.
  requests: SpecRequest[];
};

export const answerBytes = (bytes: Buffer): RequestListener =>
{
  return (_, response) =>
  {
    response.end(bytes);
  };
};

export const answerRedirect = (url: string): RequestListener =>
{
  return (_, response) =>
  {
    response.writeHead(302, { location: url });
    response.end();
  };
};

const answerJson = (status: number, text: string): RequestListener =>
{
  return (_, response) =>
  {
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(text);
  };
};

const answerUnknownPath = answerJson(
  404,
  JSON.stringify({ code: 'not-found', message: 'There is nothing here.', fix: 'Look elsewhere.' }),
);

export const SPEC_DOCUMENT_PATH = '/api/v1/packages/acme__http/document';

// A registry on this machine that answers each path, its query included, and records every request.
export const startSpecRegistry = async (answers: Record<string, RequestListener>): Promise<SpecRegistry> =>
{
  const requests: SpecRequest[] = [];
  const url = await startLoopbackServer((request, response) =>
  {
    const path = request.url ?? '';

    requests.push({ path: path, authorization: request.headers.authorization ?? null });
    (answers[path] ?? answerUnknownPath)(request, response);
  });

  return { url: new URL(url).origin, requests: requests };
};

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

export type SpecPublishedPackage = {
  context: CommandContext;
  registry: SpecRegistry;
  reportedEvents: CommandEvent[];
  // Of the programs in the store.
  programsFolderPath: string;
  // Puts the content in the place of the one before, on the same registry.
  republish: (content: SpecPublishedContent) => void;
};

// The registry with @acme/http 1.2.0 and a bell with an empty home that takes programs from it.
export const setUpSpecPublishedPackage = async (
  params: SpecPublishedContent & {
    host?: CommandContext['host'];
    token?: string;
    env?: Record<string, string>;
  },
): Promise<SpecPublishedPackage> =>
{
  // startSpecRegistry looks each path up anew at a request.
  const answers = answerPublishedContent(params);
  const registry = await startSpecRegistry(answers);
  const homeFolderPath = await createTemporaryFolder();
  const programsFolderPath = join(homeFolderPath, PROGRAMS_FOLDER_NAME);
  const workingFolderPath = join(homeFolderPath, 'work');
  const reportedEvents: CommandEvent[] = [];

  await mkdir(workingFolderPath);

  return {
    context: buildSpecCommandContextFromFetch({
      cwd: workingFolderPath,
      env: params.env ?? {},
      registryUrl: registry.url,
      fetch: fetch,
      programs: createProgramStore(programsFolderPath),
      approvals: createProgramApprovals(join(homeFolderPath, PROGRAM_APPROVALS_FILE_NAME)),
      keptPrograms: createKeptPrograms(join(homeFolderPath, KEPT_PROGRAMS_FOLDER_NAME)),
      commandFolderPath: join(homeFolderPath, 'bin'),
      host: params.host,
      token: params.token ?? null,
      report: (event) =>
      {
        reportedEvents.push(event);
      },
    }),
    registry: registry,
    reportedEvents: reportedEvents,
    programsFolderPath: programsFolderPath,
    republish: (content) =>
    {
      Object.assign(answers, answerPublishedContent(content));
    },
  };
};

// The requests for the file of a program, which come after the question alone.
export const listSpecFileRequests = (registry: SpecRegistry): SpecRequest[] =>
{
  return registry.requests.filter((request) => request.path.startsWith('/api/programs/'));
};
