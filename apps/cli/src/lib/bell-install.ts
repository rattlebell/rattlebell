import { buildInstallScriptCommand, RELEASES_URL } from '@rattlebell/contract/site';

import {
  MISE_TOOL_NAME,
  MISE_UPDATE_COMMAND,
  SCOOP_APP_NAME,
  SCOOP_UPDATE_COMMAND,
  WINGET_PACKAGE_ID,
} from './package-manager-ids.ts';

// How the running copy of bell was installed.
export type BellInstall = {
  // Stands behind the version; null where the place shows no install bell knows.
  description: string | null;
  // The sentence the notice ends with.
  updateText: string;
};

type KnownInstall = {
  // Matches the file URL of a copy in an install of this kind alone.
  fileUrlExpression: RegExp;
  installer: string;
  updateCommand: string;
};

const NPM_UPDATE_COMMAND = 'npm install --global rattlebell';

// Below the folder Scoop installs into, for one user or for the whole machine.
const scoopExecutablePattern = `/apps/${SCOOP_APP_NAME}/[^/]+/bell\\.exe$`;

// Nix and the formula of Homebrew hold the npm package too, so their folders decide before the ones of the package
// managers of Node.js.
const buildKnownInstalls = (platform: string): KnownInstall[] =>
{
  return [
    {
      fileUrlExpression: /\/nix\/store\/[^/]+-rattlebell-[^/]+\//u,
      installer: 'Nix',
      updateCommand: 'nix profile upgrade rattlebell',
    },
    {
      fileUrlExpression: /\/Cellar\/rattlebell\//u,
      installer: 'Homebrew',
      updateCommand: 'brew upgrade rattlebell',
    },
    // The folder apps/cli/install.sh and apps/cli/install.ps1 unpack the package into.
    {
      fileUrlExpression: /\/cli\/rattlebell-[^/]+\/dist\/bell\.mjs$/u,
      installer: 'the install script',
      updateCommand: buildInstallScriptCommand(platform),
    },
    // pnpm 11 starts a global install from the links of its store, pnpm 9, 10, and 12 from a .pnpm folder.
    {
      fileUrlExpression: /\/(?:\.pnpm\/rattlebell@|links\/@\/rattlebell\/)/u,
      installer: 'pnpm',
      updateCommand: 'pnpm add --global rattlebell',
    },
    {
      fileUrlExpression: /\/install\/global\/node_modules\//u,
      installer: 'bun',
      updateCommand: 'bun add --global rattlebell',
    },
    // The global folder of npm: lib/node_modules of its prefix, and %APPDATA%\npm\node_modules on Windows.
    {
      fileUrlExpression: /\/(?:lib|npm)\/node_modules\/rattlebell\/dist\/bell\.mjs$/u,
      installer: 'npm',
      updateCommand: NPM_UPDATE_COMMAND,
    },
    // mise names the folder of a tool after it, with a hyphen for each sign between its words.
    {
      fileUrlExpression: new RegExp(`/installs/${MISE_TOOL_NAME.replaceAll(/[:/]/gu, '-')}/`, 'u'),
      installer: 'mise',
      updateCommand: MISE_UPDATE_COMMAND,
    },
    // Scoop refuses the update of a global install without --global, so the default folder of one decides before the row of
    // every other folder.
    {
      fileUrlExpression: new RegExp(`/ProgramData/scoop${scoopExecutablePattern}`, 'u'),
      installer: 'Scoop',
      updateCommand: `scoop update --global ${SCOOP_APP_NAME}`,
    },
    {
      fileUrlExpression: new RegExp(scoopExecutablePattern, 'u'),
      installer: 'Scoop',
      updateCommand: SCOOP_UPDATE_COMMAND,
    },
    // The name of the source winget took the package from ends the name of the folder.
    {
      fileUrlExpression: new RegExp(`/WinGet/Packages/${WINGET_PACKAGE_ID.replace('.', '\\.')}_[^/]+/`, 'u'),
      installer: 'winget',
      updateCommand: `winget upgrade ${WINGET_PACKAGE_ID}`,
    },
  ];
};

const buildPackageInstall = (params: {
  installer: string | null;
  updateCommand: string;
}): BellInstall =>
{
  return {
    description: params.installer === null ? null : `installed with ${params.installer}`,
    updateText: `Update with: ${params.updateCommand}`,
  };
};

// The npm package in a place of its own, such as a checkout or the global folder of Yarn.
export const unknownPackageInstall = buildPackageInstall({ installer: null, updateCommand: NPM_UPDATE_COMMAND });

export const standaloneInstall: BellInstall = {
  description: 'standalone binary',
  updateText: `Download it from ${RELEASES_URL}/latest`,
};

export const findBellInstall = (params: {
  // The file URL of the copy that runs: the bundle of the npm package, or the executable of the binary.
  fileUrl: string;
  platform: string;
  // The install of a copy whose place no entry of the table matches.
  otherwise: BellInstall;
}): BellInstall =>
{
  const known = buildKnownInstalls(params.platform)
    .find((candidate) => candidate.fileUrlExpression.test(params.fileUrl));

  return known === undefined ? params.otherwise : buildPackageInstall(known);
};
