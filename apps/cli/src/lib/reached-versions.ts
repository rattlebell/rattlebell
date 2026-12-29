import type { BellError } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import { formatPackageDisplayName, formatPackageVersionDisplayName } from '@rattlebell/contract/names';

import { formatCount } from './format-count.ts';

export type ReachedVersions = {
  name: PackageName;
  versions: Version[];
};

type ReachableVersionText = 'published version' | 'version';

const wantedVersionTexts: Record<ReachableVersionText, string> = {
  'published version': 'a published one',
  'version': 'one',
};

export const buildNoVersionReachedError = (params: {
  name: PackageName;
  // As a person types the range; null for a call without one.
  rangeText: string | null;
  // What the call can reach.
  versionText: ReachableVersionText;
}): BellError =>
{
  const nameText = formatPackageDisplayName(params.name);
  const infoText = `\`bell info ${nameText}\` lists its versions`;

  if (params.rangeText === null)
  {
    return {
      code: 'version-unsatisfied',
      message: `The package ${nameText} has no ${params.versionText}, so nothing changed.`,
      fix: `${infoText}.`,
    };
  }

  return {
    code: 'version-unsatisfied',
    message:
      `The package ${nameText} has no ${params.versionText} in the range ${params.rangeText}, so nothing changed.`,
    fix: `${infoText}. Run the command again with a range that holds ${wantedVersionTexts[params.versionText]}.`,
  };
};

// A single version by its number, several by their count.
export const formatReachedVersions = (reached: ReachedVersions): string =>
{
  const [first, ...rest] = reached.versions;

  if (first !== undefined && rest.length === 0)
  {
    return formatPackageVersionDisplayName(reached.name, first);
  }

  const countText = formatCount(reached.versions.length, 'version', 'versions');

  return `${countText} of ${formatPackageDisplayName(reached.name)}`;
};
