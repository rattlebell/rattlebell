import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { PackageName } from '@rattlebell/contract/names';
import type { Integrity } from '@rattlebell/contract/versions';

import type { CapabilityReadingKey } from '../../lib/store.ts';

// From which sources the compiler reads a package of a lockfile.
export type LockedSources = {
  // Names the rule of the reading, the compiler, and each package at and below this one with its version and integrity.
  sourcesText: string;
  // null where a path package stands at or below, whose files can change under the same text, and without a compiler.
  key: CapabilityReadingKey | null;
};

export const listLockedSources = (
  _lockfile: LockfileFormat2,
  // null for a project without a pin, whose packages still have a sourcesText.
  _compilerIntegrity: Integrity | null,
): Map<PackageName, LockedSources> =>
{
  throw new Error('Not built yet.');
};

// The registry packages of the new lockfile whose sources are new or other ones. A package of a path is code of the
// person, which no registry accepts, so the review leaves it out; it can still stand below one of these.
export const listNamesToRead = (
  _previous: Map<PackageName, LockedSources>,
  _next: { lockfile: LockfileFormat2; sources: Map<PackageName, LockedSources>; },
): PackageName[] =>
{
  throw new Error('Not built yet.');
};
