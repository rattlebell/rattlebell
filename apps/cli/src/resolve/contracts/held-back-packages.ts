import type { PackageName } from '@rattlebell/contract/names';
import type { VersionAdvisory } from '@rattlebell/contract/package-document';
import type { Version } from '@rattlebell/contract/versions';

import type { ReviewedPackage } from './contract-review.ts';

// A locked package the update leaves at an older version than it would take without --no-weaker-contracts.
export type HeldBackPackage = {
  name: PackageName;
  lockedVersion: Version;
  tookVersion: Version;
  // The one the update takes without the option.
  heldBackVersion: Version;
  // The versions left out that keep it back, each compared with its locked one: its own, or those of the packages that
  // have to move with it. One entry stands for every version of a package whose locked one could not be compared.
  causes: [ReviewedPackage, ...ReviewedPackage[]];
  // Shows every change of the first cause.
  diffCommand: string;
  // Those that reach tookVersion and not heldBackVersion.
  fixedAdvisories: VersionAdvisory[];
  // Takes heldBackVersion once the update ran.
  updateCommand: string;
};
