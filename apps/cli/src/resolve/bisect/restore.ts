import type { PackageName } from '@rattlebell/contract/names';
import type { CombinedVersionRefusal } from '@rattlebell/resolver/version-refusals';

import type { PackageChange } from '../../lib/locked-packages.ts';

type RestoreCommand = {
  kind: 'command';
  command: string;
  // The package the call makes a direct dependency of the project; null where the project lists it already.
  addsDependency: PackageName | null;
  // What the call moves beside the packages it names.
  movesAlong: PackageChange[];
};

type RestoreNone = {
  kind: 'none';
  // Why the first call that was tried does not stand; no other one does.
  refusal: CombinedVersionRefusal | { kind: 'no-graph'; } | { kind: 'gave-up'; };
};

// An error or an interrupt came before it was known.
type RestoreUnsettled = {
  kind: 'unsettled';
  // A sentence.
  reason: string;
};

// The way back to the last version that proves.
export type Restore = RestoreCommand | RestoreNone | RestoreUnsettled;
