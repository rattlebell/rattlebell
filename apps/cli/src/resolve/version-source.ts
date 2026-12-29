import type { CompilerIdentity } from '@rattlebell/contract/compilers';
import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { PackageDocument, PackageVersion } from '@rattlebell/contract/package-document';
import type { Version } from '@rattlebell/contract/versions';

import type { LockedRegistryVersion } from '../lib/locked-packages.ts';
import type { LoadDocument } from './resolve.ts';

// The newest version a person can read: one the platform accepted, else the one bell info calls the newest.
export const findNewestReadableVersion = (document: PackageDocument): BellResult<PackageVersion> =>
{
  throw new Error(`Nothing finds the newest version of ${document.name} yet.`);
};

export type VersionSource = {
  root: LockedRegistryVersion;
  // Every package below the root, in the versions a check accepted it with.
  dependencies: LockedRegistryVersion[];
  // The compiler of that check; null where no check accepted the version.
  provedWith: CompilerIdentity | null;
};

export const loadVersionSource = (params: {
  name: PackageName;
  version: Version;
  loadDocument: LoadDocument;
}): Promise<BellResult<VersionSource>> =>
{
  return Promise.reject(new Error(`Nothing loads the source of ${params.name} ${params.version} yet.`));
};
