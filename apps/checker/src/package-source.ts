import type { CheckIdentity, CheckRun } from '@rattlebell/contract/checks';
import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { PackageDocument } from '@rattlebell/contract/package-document';
import type { Version } from '@rattlebell/contract/versions';

import type { RegistryObjectLoad } from './platform-check-storage.ts';

export type SourcedPackage = {
  document: PackageDocument;
  // The tarball of a version of the document, from where the document came.
  loadTarball: (version: Version) => Promise<RegistryObjectLoad>;
};

// The port of the run onto the check and the packages it proves. The error of a load names no secret.
export type PackageSource = {
  loadCheckRun: (identity: CheckIdentity) => Promise<BellResult<CheckRun>>;
  loadPackage: (name: PackageName) => Promise<BellResult<SourcedPackage>>;
};
