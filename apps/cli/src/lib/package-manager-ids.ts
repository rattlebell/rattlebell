import { PUBLIC_REPOSITORY_FULL_NAME } from '@rattlebell/contract/site';

// What bell-install.ts shares with the manifests apps/cli/release writes, or with the check of the package managers there.
// What bell-install.ts alone reads stands in that file.

export const SCOOP_APP_NAME = 'rattlebell';

export const SCOOP_UPDATE_COMMAND = `scoop update ${SCOOP_APP_NAME}`;

export const WINGET_PACKAGE_ID = 'rattlebell.rattlebell';

// The backend of mise that installs from the releases of a repository on GitHub, and that repository.
export const MISE_TOOL_NAME = `github:${PUBLIC_REPOSITORY_FULL_NAME}`;

export const MISE_UPDATE_COMMAND = `mise upgrade ${MISE_TOOL_NAME}`;
