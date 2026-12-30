import type { Version, VersionRaiseLevel } from '@rattlebell/contract/versions';
import type { ContractChange, ContractChangeTier } from '@rattlebell/contracts-comparison/contract-change';

import {
  buildCaretRange,
  compareVersions,
  isVersionSatisfying,
  raiseVersion,
  VERSION_RAISE_LEVELS,
} from '@rattlebell/contract/versions';

export type RaiseTarget = {
  level: VersionRaiseLevel;
  // null where no version is left to raise to.
  version: Version | null;
  isReached: boolean;
};

// Which part of the version number the changes ask for. The two differ only where a change is unknown.
export type VersionRaise = {
  // With each unknown change harmless.
  least: RaiseTarget;
  // With each unknown change breaking.
  most: RaiseTarget;
};

// Whether both readings of the unknown changes ask for the same. The levels alone do not tell: from 0.0.3-rc.1 on, both
// raise the patch, one to 0.0.3 and the other to 0.0.4.
export const isRaiseCertain = ({ least, most }: VersionRaise): boolean =>
{
  return least.level === most.level && least.version === most.version;
};

type AskedRaise = 'refused-by-range' | 'admitted-by-range' | 'patch';

const listAskedRaises = (tier: ContractChangeTier): Record<'least' | 'most', AskedRaise> =>
{
  switch (tier)
  {
    case 'breaking':
    case 'weaker':
      return { least: 'refused-by-range', most: 'refused-by-range' };
    case 'unknown':
      return { least: 'patch', most: 'refused-by-range' };
    case 'added':
      return { least: 'admitted-by-range', most: 'admitted-by-range' };
    case 'note':
      return { least: 'patch', most: 'patch' };
  }
};

// The release a prerelease leads to, and every other version itself. A Version holds no build metadata, so a hyphen
// starts the name of a prerelease.
const toRelease = (version: Version): Version =>
{
  return version.includes('-') ? raiseVersion(version, 'patch') ?? version : version;
};

type Raise = Omit<RaiseTarget, 'isReached'>;

const findRaise = (publishedVersion: Version, asked: AskedRaise): Raise =>
{
  const range = buildCaretRange(publishedVersion);
  const listRaises = (version: Version): Raise[] =>
  {
    return VERSION_RAISE_LEVELS.map((level) => ({ level: level, version: raiseVersion(version, level) }));
  };

  switch (asked)
  {
    case 'refused-by-range':
      // From the release, since the range of a prerelease admits that one, whichever part it raises.
      return listRaises(toRelease(publishedVersion)).findLast((raise) =>
      {
        return raise.version !== null && !isVersionSatisfying(raise.version, range);
      }) ?? { level: 'major', version: null };
    case 'admitted-by-range':
      return listRaises(publishedVersion).find((raise) =>
      {
        return raise.version !== null && isVersionSatisfying(raise.version, range);
      }) ?? findRaise(publishedVersion, 'patch');
    case 'patch':
      return { level: 'patch', version: raiseVersion(publishedVersion, 'patch') };
  }
};

export const findVersionRaise = (params: {
  publishedVersion: Version;
  nextVersion: Version;
  changes: Pick<ContractChange, 'tier'>[];
}): VersionRaise =>
{
  const askedRaises = params.changes.map((change) => listAskedRaises(change.tier));
  const buildTarget = (reading: 'least' | 'most'): RaiseTarget =>
  {
    const asked = new Set(askedRaises.map((raises) => raises[reading]));
    const strongest = (['refused-by-range', 'admitted-by-range'] as const).find((raise) => asked.has(raise));
    const raise = findRaise(params.publishedVersion, strongest ?? 'patch');

    return {
      ...raise,
      // A prerelease counts as its release, so a published 2.0.0-rc.1 would reach 2.0.0 by itself.
      isReached: raise.version !== null
        && compareVersions(params.nextVersion, params.publishedVersion) > 0
        && compareVersions(toRelease(params.nextVersion), raise.version) >= 0,
    };
  };

  return { least: buildTarget('least'), most: buildTarget('most') };
};
