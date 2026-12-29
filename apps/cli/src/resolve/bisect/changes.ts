import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';
import type { CombinedVersionRefusal } from '@rattlebell/resolver/version-refusals';

import type { PackageChangeMoved } from '../../lib/locked-packages.ts';
import type { ResolutionInputs } from '../resolve.ts';
import type { SearchedChange } from './search.ts';

export type BisectInputs = Pick<ResolutionInputs, 'root' | 'compiler' | 'locals' | 'loadDocument' | 'now'> & {
  earlier: LockfileFormat2;
  // Of the project as it stands.
  current: LockfileFormat2;
};

// A package that moved, or several that only fit together.
export type BisectChange = SearchedChange & {
  // leftVersion is where the package starts, which a later start puts behind the version of the earlier lockfile.
  packages: [PackageChangeMoved, ...PackageChangeMoved[]];
  // The version of the first package at each step, both ends among them.
  leadVersions: Version[];
};

// A package that cannot stand at the version of the earlier lockfile today.
export type LaterStart = {
  name: PackageName;
  earlierVersion: Version;
  // The first version after it that can, up to the current one.
  startVersion: Version;
  // null where only the ranges or the graphs the platform accepted keep the earlier version out.
  refusal: CombinedVersionRefusal | null;
};

// The proof with the version gave no answer, or none was possible.
type LeftOutReasonUnanswered = {
  kind: 'unanswered';
  // A sentence.
  text: string;
};

export type LeftOutReason = CombinedVersionRefusal | LeftOutReasonUnanswered;

// A version between the two ends of a change that says nothing about it.
export type LeftOutVersion = {
  name: PackageName;
  version: Version;
  reason: LeftOutReason;
};

export type BisectPlan = {
  // In the order of the search: each behind what it needs.
  changes: BisectChange[];
  // By name.
  laterStarts: LaterStart[];
  // Those no state can hold, known before any proof.
  leftOut: LeftOutVersion[];
};
