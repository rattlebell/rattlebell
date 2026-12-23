import type { Range, Version } from '@rattlebell/contract/versions';

import { isVersionSatisfying } from '@rattlebell/contract/versions';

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

// Empty for a version the package does not hold, such as one an accepted combination names and a yank took away.
export const getSingleVersionSet = (versions: PackageVersions, version: Version): VersionSet =>
{
  return versions.singles.get(version) ?? EMPTY_VERSION_SET;
};

export const getAdmittedVersionSet = (versions: PackageVersions, range: Range): VersionSet =>
{
  const known = versions.admittedByRange.get(range);

  if (known !== undefined)
  {
    return known;
  }

  const admitted = [...versions.singles].reduce((set, [version, single]) =>
  {
    return isVersionSatisfying(version, range) ? set | single : set;
  }, EMPTY_VERSION_SET);

  versions.admittedByRange.set(range, admitted);

  return admitted;
};
