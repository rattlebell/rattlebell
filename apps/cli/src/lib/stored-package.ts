import type { BellError } from '@rattlebell/contract/errors';
import type { ProofCrateSource } from '@rattlebell/proof-system/proof-crate';

import type { LockedRegistryVersion } from './locked-packages.ts';
import type { PackageStore } from './store.ts';

import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { formatPackageVersionDisplayName } from '@rattlebell/contract/names';
import { dependencyRules } from '@rattlebell/proof-system/package/rules';

import { loadInstalledManifest } from './project.ts';

type StoredPackageLoaded = {
  kind: 'loaded';
  source: ProofCrateSource;
};

// Also for a version the store does not hold.
type StoredPackageUnreadable = {
  kind: 'unreadable';
  // Its fix is for the author of a manifest, so a caller words its own.
  error: BellError;
};

// The manifest names another package or another version.
type StoredPackageMismatched = {
  kind: 'mismatched';
  // A sentence without its full stop.
  fault: string;
};

export type StoredPackageOutcome = StoredPackageLoaded | StoredPackageUnreadable | StoredPackageMismatched;

// A version of the store as the proof system takes it, which downloads nothing.
export const loadStoredPackage = async (
  store: Pick<PackageStore, 'getPackageFolderPath'>,
  version: LockedRegistryVersion,
): Promise<StoredPackageOutcome> =>
{
  const folderPath = store.getPackageFolderPath(version);
  const manifest = await loadInstalledManifest(folderPath);

  if (!manifest.success)
  {
    return { kind: 'unreadable', error: manifest.error };
  }

  const { name: foundName, version: foundVersion } = manifest.value;

  if (foundName !== version.name || foundVersion !== version.version)
  {
    return {
      kind: 'mismatched',
      fault: `${MANIFEST_FILE_NAME} of ${formatPackageVersionDisplayName(version.name, version.version)} names ${
        formatPackageVersionDisplayName(foundName, foundVersion)
      }`,
    };
  }

  return {
    kind: 'loaded',
    source: { manifest: manifest.value, folderPath: folderPath, rules: dependencyRules },
  };
};
