export const PRODUCTION_ORIGIN = 'https://rattlebell.com';

export const UPDATE_GUIDE_URL = `${PRODUCTION_ORIGIN}/docs/install-the-cli#update`;

// The fix of every error whose cause is a bell older than what it reads.
export const UPDATE_FIX = `Update the CLI as ${UPDATE_GUIDE_URL} shows, and run the command again.`;

// The command that runs the install script, which also updates an install of it. The website serves apps/cli/install.sh
// as /install and apps/cli/install.ps1 as /install.ps1.
export const buildInstallScriptCommand = (platform: string): string =>
{
  return platform === 'win32'
    ? `irm ${PRODUCTION_ORIGIN}/install.ps1 | iex`
    : `curl -fsSL ${PRODUCTION_ORIGIN}/install | sh`;
};

// On GitHub: the open source part of rattlebell, its issues, and the releases of the CLI and the proof kits.
export const PUBLIC_REPOSITORY = { owner: 'rattlebell', name: 'rattlebell' };

export const PUBLIC_REPOSITORY_FULL_NAME = `${PUBLIC_REPOSITORY.owner}/${PUBLIC_REPOSITORY.name}`;

export const buildGithubRepositoryUrl = (repository: { owner: string; name: string; }): string =>
{
  return `https://github.com/${repository.owner}/${repository.name}`;
};

export const RELEASES_URL = `${buildGithubRepositoryUrl(PUBLIC_REPOSITORY)}/releases`;
