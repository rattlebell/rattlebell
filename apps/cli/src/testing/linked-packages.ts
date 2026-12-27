import { mkdir } from 'node:fs/promises';

import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { PackageName } from '@rattlebell/contract/names';

import type { PackageStore } from '../lib/store.ts';

import { buildTargetFolderPaths, saveCrateLinks } from '../lib/links.ts';
import { getSpecValue } from './bell-result.ts';

// Links the packages of the lockfile into the project as an install does, each to a folder the spec may fill; answers
// these folders.
export const linkSpecPackages = async (params: {
  lockfile: LockfileFormat2;
  projectFolderPath: string;
  store: PackageStore;
}): Promise<Record<PackageName, string>> =>
{
  const targetFolderPaths = buildTargetFolderPaths({
    lockfile: params.lockfile,
    projectFolderPath: params.projectFolderPath,
    getPackageFolderPath: params.store.getPackageFolderPath,
  });

  for (const folderPath of Object.values(targetFolderPaths))
  {
    await mkdir(folderPath, { recursive: true });
  }

  const linked = await saveCrateLinks({
    projectFolderPath: params.projectFolderPath,
    targetFolderPaths: targetFolderPaths,
  });
  getSpecValue(linked);

  return targetFolderPaths;
};
