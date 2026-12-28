import { versionSchema } from '@rattlebell/contract/versions';
import { describe, expect, it } from 'vitest';

import { parseChecksumList } from './checksum-list.ts';
import { buildPackageManifests } from './manifests.ts';

const version = versionSchema.parse('0.13.0');

const WINDOWS_LINE = `${'ab'.repeat(32)}  bell-windows-x64.zip`;
const TARBALL_LINE = '9b26d5d5ef09772088b5c07c61d68cc330d733a8ad9fead7f58dabae1aecc323  rattlebell-0.13.0.tgz';

const buildSpecManifests = (lines: string[]): Record<string, string> =>
{
  const files = buildPackageManifests(version, parseChecksumList(lines.join('\n')));

  return Object.fromEntries(files.map((file) => [file.path, file.content]));
};

describe('buildPackageManifests', () =>
{
  // The list of a release without archives of macOS.
  const files = buildSpecManifests([`${'cd'.repeat(32)}  bell-linux-x64.tar.gz`, WINDOWS_LINE, TARBALL_LINE]);

  it('writes the manifest of Scoop, with what a bucket needs to renew it', () =>
  {
    expect(files['scoop/rattlebell.json']).toBe(`{
  "version": "0.13.0",
  "description": "The package manager of the language Rattle.",
  "homepage": "https://rattlebell.com",
  "license": "Apache-2.0",
  "architecture": {
    "64bit": {
      "url": "https://github.com/rattlebell/rattlebell/releases/download/cli-v0.13.0/bell-windows-x64.zip",
      "hash": "abababababababababababababababababababababababababababababababab"
    }
  },
  "bin": [
    "bell.exe",
    "b.cmd",
    "rattlebell.cmd"
  ],
  "checkver": {
    "url": "https://github.com/rattlebell/rattlebell/releases/latest",
    "regex": "/releases/tag/cli-v([\\\\w.-]+)"
  },
  "autoupdate": {
    "architecture": {
      "64bit": {
        "url": "https://github.com/rattlebell/rattlebell/releases/download/cli-v$version/bell-windows-x64.zip"
      }
    },
    "hash": {
      "url": "$baseurl/SHA256SUMS"
    }
  }
}
`);
  });

  it('writes the three manifests of winget', () =>
  {
    expect(files['winget/rattlebell.rattlebell.yaml']).toBe(
      `# yaml-language-server: $schema=https://aka.ms/winget-manifest.version.1.28.0.schema.json

PackageIdentifier: rattlebell.rattlebell
PackageVersion: 0.13.0
DefaultLocale: en-US
ManifestType: version
ManifestVersion: 1.28.0
`,
    );
    expect(files['winget/rattlebell.rattlebell.installer.yaml']).toBe(
      `# yaml-language-server: $schema=https://aka.ms/winget-manifest.installer.1.28.0.schema.json

PackageIdentifier: rattlebell.rattlebell
PackageVersion: 0.13.0
InstallerType: zip
NestedInstallerType: portable
NestedInstallerFiles:
  - RelativeFilePath: bell.exe
    PortableCommandAlias: bell
ArchiveBinariesDependOnPath: true
Commands:
  - bell
  - b
  - rattlebell
Installers:
  - Architecture: x64
    InstallerUrl: https://github.com/rattlebell/rattlebell/releases/download/cli-v0.13.0/bell-windows-x64.zip
    InstallerSha256: ABABABABABABABABABABABABABABABABABABABABABABABABABABABABABABABAB
ManifestType: installer
ManifestVersion: 1.28.0
`,
    );
    expect(files['winget/rattlebell.rattlebell.locale.en-US.yaml']).toBe(
      `# yaml-language-server: $schema=https://aka.ms/winget-manifest.defaultlocale.1.28.0.schema.json

PackageIdentifier: rattlebell.rattlebell
PackageVersion: 0.13.0
PackageLocale: en-US
Publisher: rattlebell
PublisherUrl: https://github.com/rattlebell
PublisherSupportUrl: https://github.com/rattlebell/rattlebell/issues
PackageName: rattlebell
PackageUrl: https://rattlebell.com
License: Apache-2.0
LicenseUrl: https://github.com/rattlebell/rattlebell/blob/main/LICENSE
ShortDescription: The package manager of the language Rattle.
Moniker: rattlebell
Tags:
  - rattle
  - rattlebell
  - package-manager
  - registry
  - cli
ReleaseNotesUrl: https://github.com/rattlebell/rattlebell/releases/tag/cli-v0.13.0
ManifestType: defaultLocale
ManifestVersion: 1.28.0
`,
    );
  });

  it('writes the release Nix takes from npm, with the integrity of its tarball', () =>
  {
    expect(files['nix/release.json']).toBe(`{
  "version": "0.13.0",
  "hash": "sha256-mybV1e8JdyCItcB8YdaMwzDXM6itn+rX9Y2rrhrswyM="
}
`);
  });

  it('writes nothing beside them', () =>
  {
    expect(Object.keys(files)).toHaveLength(5);
  });

  it.each([
    { missing: 'bell-windows-x64.zip', lines: [TARBALL_LINE] },
    { missing: 'rattlebell-0.13.0.tgz', lines: [WINDOWS_LINE] },
  ])('refuses a list without $missing', (testCase) =>
  {
    expect(() => buildSpecManifests(testCase.lines)).toThrow(`holds no line for ${testCase.missing}.`);
  });
});
