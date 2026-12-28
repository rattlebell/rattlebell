import type { Integrity, Version } from '@rattlebell/contract/versions';
import type { ManifestFile } from './manifest-file.ts';

import { buildReleaseAssetUrl } from '@rattlebell/contract/registry-layout';
import { RELEASES_URL } from '@rattlebell/contract/site';
import { integrityToHexDigest } from '@rattlebell/contract/versions';

import manifest from '../../package.json' with { type: 'json' };
import { SCOOP_APP_NAME } from '../../src/lib/package-manager-ids.ts';
import { buildExecutableName, listOtherPrograms } from '../binary-names.ts';
import { CLI_RELEASE_TAG_PREFIX } from '../npm-release-tag.ts';
import { buildJsonFile } from './manifest-file.ts';

export const buildScoopManifest = (params: {
  version: Version;
  // The zip of Windows on x86-64.
  archiveName: string;
  archiveUrl: string;
  archiveIntegrity: Integrity;
}): ManifestFile =>
{
  return buildJsonFile(`scoop/${SCOOP_APP_NAME}.json`, {
    version: params.version,
    description: manifest.description,
    homepage: manifest.homepage,
    license: manifest.license,
    architecture: {
      '64bit': {
        url: params.archiveUrl,
        hash: integrityToHexDigest(params.archiveIntegrity),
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
          url: buildReleaseAssetUrl(`${CLI_RELEASE_TAG_PREFIX}$version`, params.archiveName),
        },
      },
      hash: {
        url: '$baseurl/SHA256SUMS',
      },
    },
  });
};
