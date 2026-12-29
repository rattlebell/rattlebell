import type { Version } from '@rattlebell/contract/versions';
import type { WindowsArchive } from './windows-archive.ts';

import { buildGithubRepositoryUrl, PUBLIC_REPOSITORY, RELEASES_URL } from '@rattlebell/contract/site';
import { integrityToHexDigest } from '@rattlebell/contract/versions';

import manifest from '../../package.json' with { type: 'json' };
import { WINGET_PACKAGE_ID } from '../../src/lib/package-manager-ids.ts';
import { bellProgramNames, PROGRAM_NAME } from '../../src/lib/program-name.ts';
import { buildExecutableName } from '../binary-names.ts';
import { buildCliReleaseTag } from '../npm-release-tag.ts';

// The one microsoft/winget-pkgs asks for.
const SCHEMA_VERSION = '1.28.0';

const PACKAGE_LOCALE = 'en-US';

const buildManifestText = (params: {
  manifestType: 'version' | 'installer' | 'defaultLocale';
  version: Version;
  body: string;
}): string =>
{
  const schemaName = params.manifestType.toLowerCase();

  return `# yaml-language-server: $schema=https://aka.ms/winget-manifest.${schemaName}.${SCHEMA_VERSION}.schema.json

PackageIdentifier: ${WINGET_PACKAGE_ID}
PackageVersion: ${params.version}
${params.body}
ManifestType: ${params.manifestType}
ManifestVersion: ${SCHEMA_VERSION}
`;
};

const formatYamlList = (values: string[]): string =>
{
  return values.map((value) => `  - ${value}`).join('\n');
};

// The text of each file by its path below the folder of the manifests of all package managers.
export const buildWingetManifests = (windowsArchive: WindowsArchive): Record<string, string> =>
{
  const repositoryUrl = buildGithubRepositoryUrl(PUBLIC_REPOSITORY);

  return {
    [`winget/${WINGET_PACKAGE_ID}.yaml`]: buildManifestText({
      manifestType: 'version',
      version: windowsArchive.version,
      body: `DefaultLocale: ${PACKAGE_LOCALE}`,
    }),
    // winget refuses a second alias of bell.exe, and any .cmd file, so the other names of bell come from the folder of the
    // archive, which it puts on the PATH.
    [`winget/${WINGET_PACKAGE_ID}.installer.yaml`]: buildManifestText({
      manifestType: 'installer',
      version: windowsArchive.version,
      body: `InstallerType: zip
NestedInstallerType: portable
NestedInstallerFiles:
  - RelativeFilePath: ${buildExecutableName('win32')}
    PortableCommandAlias: ${PROGRAM_NAME}
ArchiveBinariesDependOnPath: true
Commands:
${formatYamlList(bellProgramNames)}
Installers:
  - Architecture: x64
    InstallerUrl: ${windowsArchive.archiveUrl}
    InstallerSha256: ${integrityToHexDigest(windowsArchive.archiveIntegrity).toUpperCase()}`,
    }),
    [`winget/${WINGET_PACKAGE_ID}.locale.${PACKAGE_LOCALE}.yaml`]: buildManifestText({
      manifestType: 'defaultLocale',
      version: windowsArchive.version,
      body: `PackageLocale: ${PACKAGE_LOCALE}
Publisher: ${PUBLIC_REPOSITORY.owner}
PublisherUrl: https://github.com/${PUBLIC_REPOSITORY.owner}
PublisherSupportUrl: ${repositoryUrl}/issues
PackageName: ${manifest.name}
PackageUrl: ${manifest.homepage}
License: ${manifest.license}
LicenseUrl: ${repositoryUrl}/blob/main/LICENSE
ShortDescription: ${manifest.description}
Moniker: ${manifest.name}
Tags:
${formatYamlList(manifest.keywords)}
ReleaseNotesUrl: ${RELEASES_URL}/tag/${buildCliReleaseTag(windowsArchive.version)}`,
    }),
  };
};
