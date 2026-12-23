import type { Range, Version } from '@rattlebell/contract/versions';

import { isVersionSatisfying } from '@rattlebell/contract/versions';

import { getOrBuildValue } from './get-or-build-value.ts';

// Some of the versions of one package, one bit each, so two sets meet in one operation however many versions there are.
export type VersionSet = bigint;

export const EMPTY_VERSION_SET: VersionSet = 0n;

export type PackageVersions = {
  all: VersionSet;
  // By version, the set of it alone.
  singles: Map<Version, VersionSet>;
  // Filled as the ranges are asked for.
  admittedByRange: Map<Range, VersionSet>;
};

export const buildPackageVersions = (versions: Version[]): PackageVersions =>
{
  const singles = new Map([...new Set(versions)].map((version, i) => [version, 1n << BigInt(i)]));

  return { all: (1n << BigInt(singles.size)) - 1n, singles: singles, admittedByRange: new Map() };
};

// By the text of the version list: the bits depend on the versions and their order alone, not on the package.
export type KnownPackageVersions = Map<string, PackageVersions>;

export const getOrBuildPackageVersions = (known: KnownPackageVersions, versions: Version[]): PackageVersions =>
{
  return getOrBuildValue(known, versions.join(' '), () => buildPackageVersions(versions));
};

// Empty for a version the package does not hold, such as one an accepted combination names and a yank took away.
export const getSingleVersionSet = (versions: PackageVersions, version: Version): VersionSet =>
{
  return versions.singles.get(version) ?? EMPTY_VERSION_SET;
};

export const getAdmittedVersionSet = (versions: PackageVersions, range: Range): VersionSet =>
{
  return getOrBuildValue(versions.admittedByRange, range, () =>
  {
    return [...versions.singles].reduce((set, [version, single]) =>
    {
      return isVersionSatisfying(version, range) ? set | single : set;
    }, EMPTY_VERSION_SET);
  });
};
