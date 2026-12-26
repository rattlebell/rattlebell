import type { PackageName } from '@rattlebell/contract/names';

// Relative to the folder of the project. It stands here, in pure code, because the plan of a build reads each crate
// through its link and lib/links.ts writes the links.
export const CRATE_LINKS_FOLDER_PATH = '.rattlebell/crates';

export const buildCrateLinkFolderPath = (projectFolderPath: string, crateName: PackageName): string =>
{
  return `${projectFolderPath}/${CRATE_LINKS_FOLDER_PATH}/${crateName}`;
};
