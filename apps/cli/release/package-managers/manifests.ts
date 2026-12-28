import type { Integrity, Version } from '@rattlebell/contract/versions';
import type { WindowsArchive } from './windows-archive.ts';

import { buildReleaseAssetUrl } from '@rattlebell/contract/registry-layout';

import { SCOOP_APP_NAME } from '../../src/lib/package-manager-ids.ts';
import { buildCliReleaseTag } from '../npm-release-tag.ts';
import { getListedIntegrity } from './checksum-list.ts';
import { buildNixRelease } from './nix.ts';
import { buildScoopManifest } from './scoop.ts';
import { windowsArchiveName } from './windows-archive.ts';
import { buildWingetManifests } from './winget.ts';

// The text of each file by its path below the folder packaging of the repository. checksums holds the archives of the
// release and the tarball of the npm package, as pnpm pack names it. No manifest names an archive of macOS, which a
// release may come without.
export const buildPackageManifests = (version: Version, checksums: Map<string, Integrity>): Record<string, string> =>
{
  const windowsArchive: WindowsArchive = {
    version: version,
    archiveUrl: buildReleaseAssetUrl(buildCliReleaseTag(version), windowsArchiveName),
    archiveIntegrity: getListedIntegrity(checksums, windowsArchiveName),
  };

  return {
    [`scoop/${SCOOP_APP_NAME}.json`]: buildScoopManifest(windowsArchive),
    ...buildWingetManifests(windowsArchive),
    'nix/release.json': buildNixRelease(version, getListedIntegrity(checksums, `rattlebell-${version}.tgz`)),
  };
};
