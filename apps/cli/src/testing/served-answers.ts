import type { ImportedToolchain, ListedToolchain } from '@rattlebell/contract/listed-toolchains';
import type { SpecPackageVersionParams } from '@rattlebell/contract/package-document.fixtures';

import { buildBytesAnswer, buildJsonAnswer, fakeRegistry } from '@rattlebell/contract/client.fixtures';
import { getCompilerArchives } from '@rattlebell/contract/listed-toolchains';
import {
  buildSpecPackageDocumentFromVersions,
  buildSpecPackageVersion,
} from '@rattlebell/contract/package-document.fixtures';
import { buildCompilerArchivePath } from '@rattlebell/contract/registry-layout';

import { specBuildBytes, specMacBuildBytes, specProofKitBytes } from './compiler-release.ts';
import { buildSpecCrateManifest } from './project-crates.ts';
import { serveSpecTarball } from './tarballs.ts';

export const SPEC_TOOLCHAIN_LIST_ROUTE = 'GET /api/v1/toolchain-list';

export const buildSpecDocumentRoute = (name: string): string =>
{
  return `GET /api/v1/packages/${name}/document`;
};

// Puts one version of a library on the fakeRegistry, in the place of what it served for the package.
export const serveSpecPackage = (
  name: string,
  fields: Partial<Pick<SpecPackageVersionParams, 'version' | 'platform' | 'yank' | 'advisories'>> = {},
): void =>
{
  const version = fields.version ?? '1.0.0';
  const { integrity } = serveSpecTarball({
    manifest: buildSpecCrateManifest({ name: name, version: version, root: 'src/lib.rt' }),
    files: { 'src/lib.rt': 'pub fn read() {}\n' },
  });
  const document = buildSpecPackageDocumentFromVersions({
    name: name,
    versions: [
      buildSpecPackageVersion({
        ...fields,
        name: name,
        version: version,
        integrity: integrity,
        publishedAt: '2025-01-01T00:00:00.000Z',
      }),
    ],
  });

  fakeRegistry.answerRoute(buildSpecDocumentRoute(name), [buildJsonAnswer(200, document)]);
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
