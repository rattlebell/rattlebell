import type { PackageListing } from '@rattlebell/contract/routes/packages';

import { formatVersionRefusal } from '@rattlebell/resolver/version-refusals';

import type { Span } from '../output/blocks.ts';

// Stands directly behind the number of the newest version, or behind what else is said of it. Null for a version the
// platform did not refuse.
export const buildLatestVersionRefusal = (checkState: PackageListing['latestVersionCheckState']): Span | null =>
{
  if (checkState !== 'refused')
  {
    return null;
  }

  // bell add takes such a version only with --allow-failed-proof.
  return { role: 'broken', text: `(${formatVersionRefusal({ kind: 'not-accepted', state: 'refused' })})` };
};
