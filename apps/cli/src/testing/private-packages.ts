import type { BellErrorCode } from '@rattlebell/contract/errors';
import type { SpecPlatform } from '@rattlebell/contract/package-document.fixtures';

import { buildBytesAnswer, buildJsonAnswer, fakeRegistry } from '@rattlebell/contract/client.fixtures';
import { bellErrorStatus } from '@rattlebell/contract/errors';
import {
  buildSpecPackageDocumentFromVersions,
  buildSpecPackageVersion,
  buildSpecServedProgram,
} from '@rattlebell/contract/package-document.fixtures';

import type { LockedRegistryVersion } from '../lib/locked-packages.ts';
import type { SpecRelease } from './tarballs.ts';

import { loadSpecFolderContents } from './folder-contents.ts';
import { buildSpecDocumentRoute } from './served-answers.ts';
import { buildSpecReleaseTarball } from './tarballs.ts';

export const SPEC_LOGIN_TOKEN = 'bell_cli_spec_secret';
export const SPEC_READ_TOKEN = 'bell_read_spec_secret';
// In the query of each signed address, so a spec finds one wherever it was written.
export const SPEC_SIGNATURE = 'spec_signature_secret';

const SPEC_SECRETS = [SPEC_LOGIN_TOKEN, SPEC_READ_TOKEN, SPEC_SIGNATURE];

const SPEC_STORAGE_ORIGIN = 'https://storage.test';
const SPEC_STORAGE_PATH = '/private-files/';
const MEMBERS_PATH = '/api/v1/members/';

export const SPEC_MEMBER_SCOPES_PATH = `${MEMBERS_PATH}scopes`;
export const SPEC_MEMBER_SCOPES_ROUTE = `GET ${SPEC_MEMBER_SCOPES_PATH}`;

export const buildSpecMemberDocumentPath = (name: string): string =>
{
  return `${MEMBERS_PATH}packages/${name}/document`;
};

// Where the registry answers the address of a tarball, and where the storage holds the file.
export const buildSpecMemberTarballPath = (name: string, version: string): string =>
{
  return `${MEMBERS_PATH}packages/${name}/versions/${version}/tarball`;
};

export const buildSpecStoredTarballPath = (name: string, version: string): string =>
{
  return `${SPEC_STORAGE_PATH}${name}/${version}.tgz`;
};

export const buildSpecErrorAnswer = (code: BellErrorCode): ReturnType<typeof buildJsonAnswer> =>
{
  return buildJsonAnswer(bellErrorStatus[code] ?? 500, {
    code: code,
    message: `The registry answered ${code}.`,
    fix: `Fix ${code}.`,
  });
};

export const serveSpecMemberScopes = (scopes: string[]): void =>
{
  fakeRegistry.answerRoute(SPEC_MEMBER_SCOPES_ROUTE, [
    buildJsonAnswer(200, { scopes: scopes.map((scope) => ({ scope: scope })) }),
  ]);
};

// What the member routes answer for a name that is no private package of the scope.
export const serveSpecNoMemberPackage = (name: string): void =>
{
  fakeRegistry.answerRoute(`GET ${buildSpecMemberDocumentPath(name)}`, [buildSpecErrorAnswer('not-found')]);
};

export const serveSpecNoPublicPackage = (name: string): void =>
{
  fakeRegistry.answerRoute(buildSpecDocumentRoute(name), [buildSpecErrorAnswer('not-found')]);
};

// Puts a private library of the scope acme with these releases on the fakeRegistry: its document and the address of each
// tarball for the members alone, and the file of each at its signed address.
export const serveSpecPrivateReleases = (name: string, releases: SpecRelease[]): LockedRegistryVersion[] =>
{
  const tarballs = releases.map((release) => buildSpecReleaseTarball(name, release));

  for (const { version, bytes } of tarballs)
  {
    const storedPath = buildSpecStoredTarballPath(name, version.version);

    fakeRegistry.answerRoute(`GET ${buildSpecMemberTarballPath(name, version.version)}`, [
      buildJsonAnswer(200, {
        url: `${SPEC_STORAGE_ORIGIN}${storedPath}?signature=${SPEC_SIGNATURE}`,
        expiresAt: '2026-12-31T12:00:00.000Z',
        integrity: version.integrity,
      }),
    ]);
    fakeRegistry.answerRoute(`GET ${storedPath}`, [buildBytesAnswer(200, bytes)]);
    fakeRegistry.answerRoute(`GET ${MEMBERS_PATH}packages/${name}/versions/${version.version}/contracts`, [
      buildJsonAnswer(200, { state: 'none' }),
    ]);
  }

  const document = buildSpecPackageDocumentFromVersions({
    name: name,
    versions: tarballs.map(({ version }, i) =>
    {
      return buildSpecPackageVersion({ publishedAt: '2025-01-01T00:00:00.000Z', ...releases[i], ...version });
    }),
  });

  fakeRegistry.answerRoute(`GET ${buildSpecMemberDocumentPath(name)}`, [buildJsonAnswer(200, document)]);
  serveSpecNoPublicPackage(name);

  return tarballs.map((tarball) => tarball.version);
};

type SpecServedProgram = ReturnType<typeof buildSpecServedProgram>;

// The program as the document of a private package lists it, with a signature in both of its paths.
export const signSpecProgram = (program: SpecServedProgram): SpecServedProgram =>
{
  return {
    ...program,
    path: `${program.path}?signature=${SPEC_SIGNATURE}`,
    licensesPath: `${program.licensesPath}?signature=${SPEC_SIGNATURE}`,
  };
};

// The document of a private package of the scope acme in one version.
export const serveSpecPrivateDocument = (name: string, platform: SpecPlatform = 'accepted'): void =>
{
  const document = buildSpecPackageDocumentFromVersions({
    name: name,
    versions: [buildSpecPackageVersion({ name: name, version: '1.0.0', platform: platform })],
  });

  fakeRegistry.answerRoute(`GET ${buildSpecMemberDocumentPath(name)}`, [buildJsonAnswer(200, document)]);
};

export const listSpecRequestedPaths = (): string[] =>
{
  return fakeRegistry.requests.map((request) => request.path);
};

// The requests that name the package to somebody besides its members.
export const listSpecPublicRequests = (name: string): string[] =>
{
  return listSpecRequestedPaths().filter((path) =>
  {
    return path.includes(name) && !path.startsWith(MEMBERS_PATH) && !path.startsWith(SPEC_STORAGE_PATH);
  });
};

export const findSpecSecrets = (text: string): string[] =>
{
  return SPEC_SECRETS.filter((secret) => text.includes(secret));
};

// The paths below the folder that hold a secret in their name, their link, or their content.
export const findSpecSecretPaths = async (folderPath: string): Promise<string[]> =>
{
  const contents = await loadSpecFolderContents(folderPath);

  return Object.entries(contents).flatMap(([path, content]) =>
  {
    const text = content.startsWith('file ')
      ? Buffer.from(content.slice('file '.length), 'base64').toString()
      : content;

    return findSpecSecrets(`${path} ${text}`).length === 0 ? [] : [path];
  });
};
