import type { WindowsArchive } from './windows-archive.ts';

import { buildReleaseAssetUrl } from '@rattlebell/contract/registry-layout';
import { RELEASES_URL } from '@rattlebell/contract/site';
import { integrityToHexDigest } from '@rattlebell/contract/versions';

import manifest from '../../package.json' with { type: 'json' };
import { buildExecutableName, listOtherPrograms } from '../binary-names.ts';
import { buildCliReleaseTag, CLI_RELEASE_TAG_PREFIX } from '../npm-release-tag.ts';
import { formatJsonFileText } from './json-text.ts';
import { windowsArchiveName } from './windows-archive.ts';

export const buildScoopManifest = (windowsArchive: WindowsArchive): string =>
{
  return formatJsonFileText({
    version: windowsArchive.version,
    description: manifest.description,
    homepage: manifest.homepage,
    license: manifest.license,
    architecture: {
      '64bit': {
        url: windowsArchive.archiveUrl,
        hash: integrityToHexDigest(windowsArchive.archiveIntegrity),
      },
    },
    bin: [buildExecutableName('win32'), ...listOtherPrograms('win32').map((program) => program.fileName)],
    // For a bucket whose own workflow renews its manifests, such as the ones of Scoop. The latest release is always one
    // of bell, while the newest one may be a release of proof kits.
    checkver: {
      url: `${RELEASES_URL}/latest`,
      regex: `/releases/tag/${CLI_RELEASE_TAG_PREFIX}([\\w.-]+)`,
    },
    autoupdate: {
      architecture: {
        '64bit': {
          url: buildReleaseAssetUrl(buildCliReleaseTag('$version'), windowsArchiveName),
        },
      },
      hash: {
        url: '$baseurl/SHA256SUMS',
      },
    },
  });
};
