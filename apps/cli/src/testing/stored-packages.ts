import { mkdir } from 'node:fs/promises';

import type { ProjectManifest } from '@rattlebell/contract/manifest';

import type { LockedRegistryVersion } from '../lib/locked-packages.ts';
import type { PackageStore } from '../lib/store.ts';

import { saveManifest } from '../lib/project.ts';
import { getSpecValue } from './bell-result.ts';
import { SPEC_INTEGRITY } from './project-crates.ts';

export const toSpecStoredVersion = (manifest: ProjectManifest): LockedRegistryVersion =>
{
  return { name: manifest.name, version: manifest.version, integrity: SPEC_INTEGRITY };
};

// Puts the manifest at the place of a version, its own where none is named, without an archive; answers the folder.
export const saveSpecStoredManifest = async (
  store: PackageStore,
  manifest: ProjectManifest,
  version: LockedRegistryVersion = toSpecStoredVersion(manifest),
): Promise<string> =>
{
  const folderPath = store.getPackageFolderPath(version);

  await mkdir(folderPath, { recursive: true });
  getSpecValue(await saveManifest({ folderPath: folderPath, manifest: manifest }));

  return folderPath;
};
