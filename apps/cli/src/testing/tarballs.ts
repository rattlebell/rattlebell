import type { ProjectManifest } from '@rattlebell/contract/manifest';
import type { SpecPackageVersionParams } from '@rattlebell/contract/package-document.fixtures';

import { packPackageFiles } from '@rattlebell/archive/archive.fixtures';
import { buildBytesAnswer, fakeRegistry } from '@rattlebell/contract/client.fixtures';
import { buildTarballPath } from '@rattlebell/contract/registry-layout';

import type { LockedRegistryVersion } from '../lib/locked-packages.ts';

import { buildSpecCrateManifest } from './project-crates.ts';

type SpecTarballSource = {
  manifest: ProjectManifest;
  // The text of each file beside the manifest, by its path in the package.
  files: Record<string, string>;
};

type SpecTarball = {
  // As the registry lists it.
  version: LockedRegistryVersion;
  bytes: Buffer;
};

export const buildSpecTarball = (source: SpecTarballSource): SpecTarball =>
{
  const packed = packPackageFiles(source.manifest, source.files);

  return {
    version: { name: source.manifest.name, version: source.manifest.version, integrity: packed.integrity },
    bytes: packed.tarball,
  };
};

export type SpecRelease =
  & Pick<
    SpecPackageVersionParams,
    'version' | 'state' | 'dependencies' | 'platform' | 'yank' | 'advisories'
  >
  & {
    // Those its manifest names and the registry does not list.
    unlistedDependencies?: Record<string, string>;
    // Beside the manifest; left out, a library whose source names its version.
    files?: Record<string, string>;
  };

export const buildSpecReleaseTarball = (name: string, release: SpecRelease): SpecTarball =>
{
  return buildSpecTarball({
    manifest: buildSpecCrateManifest({
      name: name,
      version: release.version,
      root: 'src/lib.rt',
      dependencies: { ...release.dependencies, ...release.unlistedDependencies },
    }),
    files: release.files ?? { 'src/lib.rt': `// ${name} ${release.version}\n` },
  });
};

const serveBuiltTarball = (tarball: SpecTarball): LockedRegistryVersion =>
{
  const { version, bytes } = tarball;

  fakeRegistry.answerRoute(`GET ${buildTarballPath(version.name, version.version)}`, [buildBytesAnswer(200, bytes)]);

  return version;
};

// Serves the tarball from the fakeRegistry, in the place of one it served for the same version.
export const serveSpecTarball = (source: SpecTarballSource): LockedRegistryVersion =>
{
  return serveBuiltTarball(buildSpecTarball(source));
};

// The same for the tarball of a release.
export const serveSpecReleaseTarball = (name: string, release: SpecRelease): LockedRegistryVersion =>
{
  return serveBuiltTarball(buildSpecReleaseTarball(name, release));
};
