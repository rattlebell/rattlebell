import type { Integrity, Version } from '@rattlebell/contract/versions';
import type { ManifestFile } from './manifest-file.ts';

import { buildGithubRepositoryUrl, PUBLIC_REPOSITORY, RELEASES_URL } from '@rattlebell/contract/site';
import { integrityToHexDigest } from '@rattlebell/contract/versions';

import manifest from '../../package.json' with { type: 'json' };
import { WINGET_PACKAGE_ID } from '../../src/lib/package-manager-ids.ts';
import { bellProgramNames, PROGRAM_NAME } from '../../src/lib/program-name.ts';
import { buildExecutableName } from '../binary-names.ts';
import { CLI_RELEASE_TAG_PREFIX } from '../npm-release-tag.ts';

// The one microsoft/winget-pkgs asks for.
const SCHEMA_VERSION = '1.28.0';

const PACKAGE_LOCALE = 'en-US';

const buildManifestFile = (params: {
  // Stands between the id of the package and the ending of the name.
  nameSuffix: string;
  manifestType: 'version' | 'installer' | 'defaultLocale';
  version: Version;
  body: string;
}): ManifestFile =>
{
  const schemaName = params.manifestType.toLowerCase();

  return {
    path: `winget/${WINGET_PACKAGE_ID}${params.nameSuffix}.yaml`,
    content: `# yaml-language-server: $schema=https://aka.ms/winget-manifest.${schemaName}.${SCHEMA_VERSION}.schema.json

PackageIdentifier: ${WINGET_PACKAGE_ID}
PackageVersion: ${params.version}
${params.body}
ManifestType: ${params.manifestType}
ManifestVersion: ${SCHEMA_VERSION}
`,
  };
};

const formatYamlList = (values: string[]): string =>
{
  return values.map((value) => `  - ${value}`).join('\n');
};

export const buildWingetManifests = (params: {
  version: Version;
  // The zip of Windows on x86-64.
  archiveUrl: string;
  archiveIntegrity: Integrity;
}): ManifestFile[] =>
{
  const repositoryUrl = buildGithubRepositoryUrl(PUBLIC_REPOSITORY);

  return [
    buildManifestFile({
      nameSuffix: '',
      manifestType: 'version',
      version: params.version,
      body: `DefaultLocale: ${PACKAGE_LOCALE}`,
    }),
    // winget takes one nested file of a name alone, so the folder of the archive on the PATH, and not an alias, gives the
    // other names of bell.
    buildManifestFile({
      nameSuffix: '.installer',
      manifestType: 'installer',
      version: params.version,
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
    InstallerUrl: ${params.archiveUrl}
    InstallerSha256: ${integrityToHexDigest(params.archiveIntegrity).toUpperCase()}`,
    }),
    buildManifestFile({
      nameSuffix: `.locale.${PACKAGE_LOCALE}`,
      manifestType: 'defaultLocale',
      version: params.version,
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
ReleaseNotesUrl: ${RELEASES_URL}/tag/${CLI_RELEASE_TAG_PREFIX}${params.version}`,
    }),
  ];
};
