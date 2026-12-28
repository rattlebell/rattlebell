// The names under which bell stands in the package managers whose manifests apps/cli/release writes, each with the command
// that updates it there. The manifests, the place of an install, and the update notice have to agree on them.

export const SCOOP_APP_NAME = 'rattlebell';

export const SCOOP_UPDATE_COMMAND = `scoop update ${SCOOP_APP_NAME}`;

export const WINGET_PACKAGE_ID = 'rattlebell.rattlebell';

export const WINGET_UPDATE_COMMAND = `winget upgrade ${WINGET_PACKAGE_ID}`;

// The backend of mise that installs from the releases of a repository on GitHub, and that repository.
export const MISE_TOOL_NAME = 'github:rattlebell/rattlebell';

export const MISE_UPDATE_COMMAND = `mise upgrade ${MISE_TOOL_NAME}`;
