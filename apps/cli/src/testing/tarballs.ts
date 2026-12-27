import type { ProjectManifest } from '@rattlebell/contract/manifest';

import { buildGzipArchive } from '@rattlebell/archive/archive.fixtures';
import { computeIntegrity } from '@rattlebell/archive/integrity';
import { buildBytesAnswer, fakeRegistry } from '@rattlebell/contract/client.fixtures';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { buildTarballPath } from '@rattlebell/contract/registry-layout';

import type { LockedRegistryVersion } from '../lib/locked-packages.ts';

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
  const texts = { [MANIFEST_FILE_NAME]: JSON.stringify(source.manifest), ...source.files };
  const bytes = buildGzipArchive(
    Object.entries(texts).map(([path, text]) =>
    {
      return { path: path, type: 'File', mode: 0o644, body: text };
    }),
  );

  return {
    version: { name: source.manifest.name, version: source.manifest.version, integrity: computeIntegrity(bytes) },
    bytes: bytes,
  };
};

// Serves the tarball from the fakeRegistry, in the place of one it served for the same version.
export const serveSpecTarball = (source: SpecTarballSource): LockedRegistryVersion =>
{
  const { version, bytes } = buildSpecTarball(source);

  fakeRegistry.answerRoute(`GET ${buildTarballPath(version.name, version.version)}`, [buildBytesAnswer(200, bytes)]);

  return version;
};
