import type { Integrity, Version } from '@rattlebell/contract/versions';
import type { ManifestFile } from './manifest-file.ts';

import { buildReleaseAssetUrl } from '@rattlebell/contract/registry-layout';

import { buildBinaryArchiveName } from '../binary-names.ts';
import { CLI_RELEASE_TAG_PREFIX } from '../npm-release-tag.ts';
import { getListedIntegrity } from './checksum-list.ts';
import { buildNixRelease } from './nix.ts';
import { buildScoopManifest } from './scoop.ts';
import { buildWingetManifests } from './winget.ts';

// checksums holds the archives of the release and the tarball of the npm package, as pnpm pack names it. No manifest
// names an archive of macOS, which a release may come without.
export const buildPackageManifests = (version: Version, checksums: Map<string, Integrity>): ManifestFile[] =>
{
  const archiveName = buildBinaryArchiveName('win32', 'x64');
  const windowsArchive = {
    version: version,
    archiveName: archiveName,
    archiveUrl: buildReleaseAssetUrl(`${CLI_RELEASE_TAG_PREFIX}${version}`, archiveName),
    archiveIntegrity: getListedIntegrity(checksums, archiveName),
  };

  return [
    buildScoopManifest(windowsArchive),
    ...buildWingetManifests(windowsArchive),
    buildNixRelease(version, getListedIntegrity(checksums, `rattlebell-${version}.tgz`)),
  ];
};
