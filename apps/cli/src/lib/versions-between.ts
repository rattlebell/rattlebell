import type { Version } from '@rattlebell/contract/versions';

import { compareVersions } from '@rattlebell/contract/versions';

// Strictly between the two versions, in the order from the first one to the second one, which can be the lower one.
export const listVersionsBetween = <TEntry extends { version: Version; }>(
  entries: TEntry[],
  ends: { from: Version; to: Version; },
): TEntry[] =>
{
  const isDowngrade = compareVersions(ends.from, ends.to) > 0;
  const compareAlong = (left: Version, right: Version): number =>
  {
    return isDowngrade ? compareVersions(right, left) : compareVersions(left, right);
  };

  return entries
    .filter(({ version }) => compareAlong(ends.from, version) < 0 && compareAlong(version, ends.to) < 0)
    .toSorted((left, right) => compareAlong(left.version, right.version));
};
