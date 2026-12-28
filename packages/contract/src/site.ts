export const PRODUCTION_ORIGIN = 'https://rattlebell.com';

export const UPDATE_GUIDE_URL = `${PRODUCTION_ORIGIN}/docs/install-the-cli#update`;

export const INSTALL_SCRIPT_COMMAND = `curl -fsSL ${PRODUCTION_ORIGIN}/install | sh`;

// The fix of every error whose cause is a bell older than what it reads.
export const UPDATE_FIX = `Update the CLI as ${UPDATE_GUIDE_URL} shows, and run the command again.`;

// On GitHub: the open source part of rattlebell, its issues, and the releases of the CLI and the proof kits.
export const PUBLIC_REPOSITORY = { owner: 'rattlebell', name: 'rattlebell' };

export const PUBLIC_REPOSITORY_FULL_NAME = `${PUBLIC_REPOSITORY.owner}/${PUBLIC_REPOSITORY.name}`;

export const buildGithubRepositoryUrl = (repository: { owner: string; name: string; }): string =>
{
  return `https://github.com/${repository.owner}/${repository.name}`;
};

export const RELEASES_URL = `${buildGithubRepositoryUrl(PUBLIC_REPOSITORY)}/releases`;
