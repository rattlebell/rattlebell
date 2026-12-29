import type { Version } from '@rattlebell/contract/versions';
import type { WindowsArchive } from './package-managers/windows-archive.ts';

import { ok } from 'node:assert';
import { exec } from 'node:child_process';
import { mkdtempDisposable, readFile, realpath, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';

import { writeFolderFiles } from '@rattlebell/archive/folder-files';
import { computeIntegrity } from '@rattlebell/archive/integrity';
import { listenOnFreePort } from '@rattlebell/child-process/free-port';
import { PUBLIC_REPOSITORY_FULL_NAME } from '@rattlebell/contract/site';
import { integrityToHexDigest, versionSchema } from '@rattlebell/contract/versions';

import {
  MISE_TOOL_NAME,
  MISE_UPDATE_COMMAND,
  SCOOP_UPDATE_COMMAND,
  WINGET_PACKAGE_ID,
} from '../src/lib/package-manager-ids.ts';
import { archiveName, archivePath } from './binary-archive.ts';
import { buildCliReleaseTag, CLI_RELEASE_TAG_PREFIX } from './npm-release-tag.ts';
import { buildScoopManifest } from './package-managers/scoop.ts';
import { buildWingetManifests } from './package-managers/winget.ts';

// Installs the archive of build:binary through each package manager of this system, from a stand-in of the releases on
// 127.0.0.1, and updates it. Scoop and winget leave bell on the machine, so this is a check for a machine of the CI.

type PackageManager = {
  // As bell names it.
  installer: string;
  platforms: NodeJS.Platform[];
  // What it reads of the latest version from the work folder, each text by its path there.
  buildLocalFiles: () => Record<string, string>;
  installCommand: string;
  updateCommand: string;
  // Starts the bell it installed.
  versionCommand: string;
};

const runShellCommand = promisify(exec);

await using workFolder = await mkdtempDisposable(join(tmpdir(), 'bell-package-managers-'));
const workFolderPath = await realpath(workFolder.path);
const terminalScriptPath = join(workFolderPath, 'terminal.cjs');

const archive = await readFile(archivePath);
const archiveIntegrity = computeIntegrity(archive);

await using server = createServer((request, response) =>
{
  const body = pathToBody(new URL(request.url ?? '/', origin).pathname);

  response.statusCode = body === null ? 404 : 200;
  response.end(body);
});
const origin = `http://127.0.0.1:${await listenOnFreePort(server)}`;

// A version counts as installed once the output holds it, so neither may be a part of the address, whose numbers between
// dots end at 255, or of what else a package manager prints.
const versionBefore = versionSchema.parse('0.4711.1');
const versionAfter = versionSchema.parse('0.4711.2');
ok(!origin.includes(versionBefore) && !origin.includes(versionAfter), `${origin} holds a version of the check.`);

let latestVersion = versionBefore;

const buildArchivePath = (version: Version): string =>
{
  return `/download/${buildCliReleaseTag(version)}/${archiveName}`;
};

const buildLatestArchiveUrl = (): string =>
{
  return `${origin}${buildArchivePath(latestVersion)}`;
};

// Only for the package managers of Windows, where the archive of this system is the one of Windows.
const buildLatestWindowsArchive = (): WindowsArchive =>
{
  return { version: latestVersion, archiveUrl: buildLatestArchiveUrl(), archiveIntegrity: archiveIntegrity };
};

// A release as the REST API of GitHub answers it, old enough for the time mise lets pass before it takes one.
const buildGithubRelease = (tag: string, assets: { name: string; browser_download_url: string; }[]) =>
{
  return {
    tag_name: tag,
    draft: false,
    prerelease: false,
    created_at: '2026-01-01T00:00:00Z',
    published_at: '2026-01-01T00:00:00Z',
    assets: assets.map((asset) =>
    {
      return { ...asset, url: asset.browser_download_url, digest: `sha256:${integrityToHexDigest(archiveIntegrity)}` };
    }),
  };
};

const buildLatestGithubRelease = () =>
{
  return buildGithubRelease(buildCliReleaseTag(latestVersion), [
    { name: archiveName, browser_download_url: buildLatestArchiveUrl() },
  ]);
};

const API_PATH = `/api/repos/${PUBLIC_REPOSITORY_FULL_NAME}/releases`;

const pathToBody = (path: string): Buffer | string | null =>
{
  switch (path)
  {
    case buildArchivePath(latestVersion):
      return archive;
    case '/rattlebell.json':
      return buildScoopManifest(buildLatestWindowsArchive());
    case API_PATH:
      // The newest release of the repository may be one of proof kits.
      return JSON.stringify([buildGithubRelease('proof-kit@0.0.0', []), buildLatestGithubRelease()]);
    case `${API_PATH}/latest`:
    case `${API_PATH}/tags/${buildCliReleaseTag(latestVersion)}`:
      return JSON.stringify(buildLatestGithubRelease());
    default:
      return null;
  }
};

const wingetManifestsPath = join(workFolderPath, 'winget');
const wingetInstallCommand =
  `winget install --manifest "${wingetManifestsPath}" --accept-package-agreements --disable-interactivity`;
const wingetInstallPath = `%LOCALAPPDATA%\\Microsoft\\WinGet\\Packages\\${WINGET_PACKAGE_ID}__DefaultSource`;

const packageManagers: PackageManager[] = [
  {
    installer: 'mise',
    platforms: ['darwin', 'linux', 'win32'],
    buildLocalFiles: () => ({}),
    installCommand:
      `mise use --global "${MISE_TOOL_NAME}[version_prefix=${CLI_RELEASE_TAG_PREFIX},api_url=${origin}/api]"`,
    updateCommand: MISE_UPDATE_COMMAND,
    versionCommand: 'mise exec -- bell --version',
  },
  {
    installer: 'Scoop',
    platforms: ['win32'],
    buildLocalFiles: () => ({}),
    installCommand: `scoop install ${origin}/rattlebell.json`,
    updateCommand: SCOOP_UPDATE_COMMAND,
    versionCommand: 'bell --version',
  },
  {
    installer: 'winget',
    platforms: ['win32'],
    buildLocalFiles: () => buildWingetManifests(buildLatestWindowsArchive()),
    installCommand: wingetInstallCommand,
    // winget upgrade finds only what came from one of its sources, which this stand-in does not replace. An install from a
    // file replaces the version before it in the same folder.
    updateCommand: wingetInstallCommand,
    // winget puts the folder on the PATH of the processes that start after it alone.
    versionCommand: `"${wingetInstallPath}\\bell.exe" --version`,
  },
];

const runLoggedCommand = async (command: string, env: NodeJS.ProcessEnv): Promise<string> =>
{
  console.log(`$ ${command}`);

  const output = await runShellCommand(command, {
    cwd: workFolderPath,
    env: {
      ...process.env,
      MISE_DATA_DIR: join(workFolderPath, 'mise'),
      MISE_CONFIG_DIR: join(workFolderPath, 'mise-config'),
      MISE_STATE_DIR: join(workFolderPath, 'mise-state'),
      MISE_CACHE_DIR: join(workFolderPath, 'mise-cache'),
      // Its host of the version lists knows nothing of the stand-in, and a cached list nothing of the second version.
      MISE_USE_VERSIONS_HOST: '0',
      MISE_FETCH_REMOTE_VERSIONS_CACHE: '0',
      ...env,
    },
  });

  const text = `${output.stdout}${output.stderr}`;

  console.log(text);

  return text;
};

// bell names its install to a person alone, whom it sees by a terminal and outside of a CI.
await writeFile(terminalScriptPath, 'process.stdout.isTTY = true; process.stdout.hasColors = () => false;');
const personEnv = { CI: undefined, NODE_OPTIONS: `--require=${terminalScriptPath}` };

const publishVersion = async (packageManager: PackageManager, version: Version): Promise<void> =>
{
  latestVersion = version;
  await writeFolderFiles(workFolderPath, packageManager.buildLocalFiles());
};

const validateInstall = async (packageManager: PackageManager, command: string): Promise<void> =>
{
  // Each package manager names the version it installed. A request is no sign of it: mise takes an archive whose digest it
  // knows from its cache.
  const installText = await runLoggedCommand(command, {});
  ok(installText.includes(latestVersion), `The package manager did not install ${latestVersion}.`);

  const versionText = await runLoggedCommand(packageManager.versionCommand, personEnv);
  ok(versionText.includes(`installed with ${packageManager.installer}`), 'bell does not name the package manager.');
};

for (const packageManager of packageManagers)
{
  const isOfOtherSystem = !packageManager.platforms.includes(process.platform);

  await test(`${packageManager.installer} installs bell and updates it`, { skip: isOfOtherSystem }, async () =>
  {
    await publishVersion(packageManager, versionBefore);
    await validateInstall(packageManager, packageManager.installCommand);
    await publishVersion(packageManager, versionAfter);
    await validateInstall(packageManager, packageManager.updateCommand);
  });
}
