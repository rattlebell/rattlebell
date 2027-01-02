import type { LockedPackage, LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { PackageName } from '@rattlebell/contract/names';
import type { Integrity } from '@rattlebell/contract/versions';

import type { LockedRegistryVersion } from '../../lib/locked-packages.ts';
import type { CapabilityReadingKey } from '../../lib/store.ts';

import { CAPABILITY_READING_RULE_VERSION } from '@rattlebell/contract/capabilities';
import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { findOwnEntry, listPackageEntries } from '@rattlebell/contract/names';
import { collectReachableNames } from '@rattlebell/proof-system/crate/graph';

import { listLockedRegistryVersions } from '../../lib/locked-packages.ts';

// From which sources the compiler reads a package of a lockfile.
export type LockedSources = {
  // Names the rule of the reading, the compiler, and each package at and below this one with its version and integrity.
  sourcesText: string;
  // null where a path package stands at or below, whose files can change under the same text, and without a compiler.
  key: CapabilityReadingKey | null;
};

const toSourceEntry = (name: PackageName, entry: LockedPackage | null): string[] =>
{
  if (entry === null)
  {
    return [name];
  }

  switch (entry.source)
  {
    case 'registry':
      return [name, entry.version, entry.integrity];
    case 'path':
      return [name, entry.path];
  }
};

export const listLockedSources = (
  lockfile: LockfileFormat2,
  // null for a project without a pin, whose packages still have a sourcesText.
  compilerIntegrity: Integrity | null,
): Map<PackageName, LockedSources> =>
{
  const buildLockedSources = (name: PackageName, lockedPackage: LockedPackage): LockedSources =>
  {
    const reachedNames = collectReachableNames({
      startNames: [name],
      getNextNames: (reachedName) => findOwnEntry(lockfile.packages, reachedName)?.dependencies ?? [],
    });
    const reachedEntries = [...reachedNames.keys()]
      .toSorted(compareCodeUnits)
      .map((reachedName) => [reachedName, findOwnEntry(lockfile.packages, reachedName)] as const);
    // JSON, so no two lists of sources share one text.
    const sourcesText = JSON.stringify({
      readingRule: CAPABILITY_READING_RULE_VERSION,
      compilerIntegrity: compilerIntegrity,
      packages: reachedEntries.map(([reachedName, entry]) => toSourceEntry(reachedName, entry)),
    });

    if (
      compilerIntegrity === null
      || lockedPackage.source !== 'registry'
      || reachedEntries.some(([, entry]) => entry?.source !== 'registry')
    )
    {
      return { sourcesText: sourcesText, key: null };
    }

    return {
      sourcesText: sourcesText,
      key: {
        name: name,
        version: lockedPackage.version,
        integrity: lockedPackage.integrity,
        sourcesText: sourcesText,
      },
    };
  };

  return new Map(
    listPackageEntries(lockfile.packages).map(([name, lockedPackage]) =>
    {
      return [name, buildLockedSources(name, lockedPackage)];
    }),
  );
};

// The registry packages of the new lockfile whose sources are new or other ones. A package of a path is code of the
// person, which no registry accepts, so the review leaves it out; it can still stand below one of these.
export const listVersionsToRead = (
  previous: Map<PackageName, LockedSources>,
  next: { lockfile: LockfileFormat2; sources: Map<PackageName, LockedSources>; },
): LockedRegistryVersion[] =>
{
  return listLockedRegistryVersions(next.lockfile).filter((locked) =>
  {
    return next.sources.get(locked.name)?.sourcesText !== previous.get(locked.name)?.sourcesText;
  });
};
