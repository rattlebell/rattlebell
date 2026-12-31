import type { ImportedToolchain, ListedToolchain } from '@rattlebell/contract/listed-toolchains';
import type { SpecPackageVersionParams } from '@rattlebell/contract/package-document.fixtures';

import { buildBytesAnswer, buildJsonAnswer, fakeRegistry } from '@rattlebell/contract/client.fixtures';
import { getCompilerArchives } from '@rattlebell/contract/listed-toolchains';
import {
  buildSpecPackageDocumentFromVersions,
  buildSpecPackageVersion,
} from '@rattlebell/contract/package-document.fixtures';
import { buildCompilerArchivePath } from '@rattlebell/contract/registry-layout';

import type { LockedRegistryVersion } from '../lib/locked-packages.ts';
import type { SpecRelease } from './tarballs.ts';

import { specBuildBytes, specMacBuildBytes, specProofKitBytes } from './compiler-release.ts';
import { serveSpecContracts, SPEC_PACKAGES_PATH } from './contracts.ts';
import { buildSpecReleaseTarball, serveSpecTarball } from './tarballs.ts';

export const SPEC_TOOLCHAIN_LIST_ROUTE = 'GET /api/v1/toolchain-list';

export const buildSpecDocumentRoute = (name: string, packagesPath: string = SPEC_PACKAGES_PATH): string =>
{
  return `GET ${packagesPath}${name}/document`;
};

// Puts the document of a package with these versions on the fakeRegistry, in the place of what it served for the
// package. Each is old enough for an install where it states no other time, and the registry holds the contracts of none.
export const serveSpecVersions = (
  versions: (LockedRegistryVersion & Partial<SpecPackageVersionParams>)[],
  packagesPath: string = SPEC_PACKAGES_PATH,
): void =>
{
  const [firstVersion] = versions;

  if (firstVersion === undefined)
  {
    throw new Error('The spec serves a package without a version.');
  }

  for (const version of versions)
  {
    serveSpecContracts({ ...version, packagesPath: packagesPath }, null);
  }

  const document = buildSpecPackageDocumentFromVersions({
    name: firstVersion.name,
    versions: versions.map((version) =>
    {
      return buildSpecPackageVersion({ publishedAt: '2025-01-01T00:00:00.000Z', ...version });
    }),
  });

  fakeRegistry.answerRoute(buildSpecDocumentRoute(firstVersion.name, packagesPath), [buildJsonAnswer(200, document)]);
};

// Puts a library with these releases on the fakeRegistry, in the place of what it served for the package: its document,
// and the tarball of each.
export const serveSpecReleases = (name: string, releases: SpecRelease[]): LockedRegistryVersion[] =>
{
  const served = releases.map((release) => serveSpecTarball(buildSpecReleaseTarball(name, release)));

  serveSpecVersions(served.map((version, i) => ({ ...releases[i], ...version })));

  return served;
};

// Such a library in one version, whose source is the same in each.
export const serveSpecPackage = (
  name: string,
  fields: Partial<Pick<SpecRelease, 'version' | 'platform' | 'yank' | 'advisories'>> = {},
): void =>
{
  serveSpecReleases(name, [{ version: '1.0.0', ...fields, files: { 'src/lib.rt': 'pub fn read() {}\n' } }]);
};

// Puts the archives of a release of compiler-release.ts on the fakeRegistry.
export const serveSpecArchives = (toolchain: ImportedToolchain): void =>
{
  const { build, proofKit } = getCompilerArchives(toolchain);
  const buildBytes = toolchain.compiler.target === 'aarch64-darwin' ? specMacBuildBytes : specBuildBytes;

  fakeRegistry.answerRoute(`GET ${buildCompilerArchivePath(build)}`, [buildBytesAnswer(200, buildBytes)]);

  if (proofKit !== null)
  {
    fakeRegistry.answerRoute(`GET ${buildCompilerArchivePath(proofKit)}`, [buildBytesAnswer(200, specProofKitBytes)]);
  }
};

export const serveSpecToolchainList = (toolchains: ListedToolchain[]): void =>
{
  fakeRegistry.answerRoute(SPEC_TOOLCHAIN_LIST_ROUTE, [buildJsonAnswer(200, { toolchains: toolchains })]);
};
