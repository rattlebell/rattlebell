import { buildInstallScriptCommand } from '@rattlebell/contract/site';

type KnownInstall = {
  // Matches the URL of the bundle in an install of this kind alone.
  bundleUrlExpression: RegExp;
  updateCommand: string;
};

const NPM_UPDATE_COMMAND = 'npm install --global rattlebell';

// The formula of Homebrew installs through npm too, so its folder decides before the ones of the package managers.
const buildKnownInstalls = (platform: string): KnownInstall[] =>
{
  return [
    { bundleUrlExpression: /\/Cellar\/rattlebell\//u, updateCommand: 'brew upgrade rattlebell' },
    // The folder apps/cli/install.sh and apps/cli/install.ps1 unpack the package into.
    {
      bundleUrlExpression: /\/cli\/rattlebell-[^/]+\/dist\/bell\.mjs$/u,
      updateCommand: buildInstallScriptCommand(platform),
    },
    { bundleUrlExpression: /\/node_modules\/\.pnpm\//u, updateCommand: 'pnpm add --global rattlebell' },
    { bundleUrlExpression: /\/install\/global\/node_modules\//u, updateCommand: 'bun add --global rattlebell' },
  ];
};

// The command that updates the running bell by the way it was installed, npm where the URL shows no other.
export const findUpdateCommand = (bundleUrl: string, platform: string): string =>
{
  const install = buildKnownInstalls(platform).find((candidate) => candidate.bundleUrlExpression.test(bundleUrl));

  return install?.updateCommand ?? NPM_UPDATE_COMMAND;
};
