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

import { specBuildBytes, specMacBuildBytes, specProofKitBytes } from './compiler-release.ts';
import { buildSpecCrateManifest } from './project-crates.ts';
import { serveSpecTarball } from './tarballs.ts';

export const SPEC_TOOLCHAIN_LIST_ROUTE = 'GET /api/v1/toolchain-list';

export const buildSpecDocumentRoute = (name: string): string =>
{
  return `GET /api/v1/packages/${name}/document`;
};

export const buildSpecContractsRoute = (name: string, version: string): string =>
{
  return `GET /api/v1/packages/${name}/versions/${version}/contracts`;
};

// Puts the document of a package with these versions on the fakeRegistry, in the place of what it served for the
// package. Each is old enough for an install where it states no other time, and none has a contracts document.
export const serveSpecVersions = (versions: (LockedRegistryVersion & Partial<SpecPackageVersionParams>)[]): void =>
{
  const [firstVersion] = versions;

  if (firstVersion === undefined)
  {
    throw new Error('The spec serves a package without a version.');
  }

  const document = buildSpecPackageDocumentFromVersions({
    name: firstVersion.name,
    versions: versions.map((version) =>
    {
      return buildSpecPackageVersion({ publishedAt: '2025-01-01T00:00:00.000Z', ...version });
    }),
  });

  fakeRegistry.answerRoute(buildSpecDocumentRoute(firstVersion.name), [buildJsonAnswer(200, document)]);
  versions.forEach((version) =>
  {
    fakeRegistry.answerRoute(buildSpecContractsRoute(version.name, version.version), [
      buildJsonAnswer(200, { state: 'none' }),
    ]);
  });
};

// Puts one version of a library on the fakeRegistry, in the place of what it served for the package.
export const serveSpecPackage = (
  name: string,
  fields: Partial<Pick<SpecPackageVersionParams, 'version' | 'platform' | 'yank'>> = {},
): void =>
{
  const served = serveSpecTarball({
    manifest: buildSpecCrateManifest({ name: name, version: fields.version ?? '1.0.0', root: 'src/lib.rt' }),
    files: { 'src/lib.rt': 'pub fn read() {}\n' },
  });

  serveSpecVersions([{ ...fields, ...served }]);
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
