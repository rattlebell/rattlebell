import type { LockedPackage } from '@rattlebell/contract/lockfile';
import type { PackageName } from '@rattlebell/contract/names';

import { formatPackageDisplayName } from '@rattlebell/contract/names';

import type { Span } from './blocks.ts';

import { formatLockedPackage } from '../lib/locked-packages.ts';

// null for a package rattlebell.lock holds no entry for.
export const buildLockedText = (locked: LockedPackage | null): Span[] =>
{
  return locked === null
    ? [{ role: 'attention', text: 'not installed' }]
    : [{ role: 'content', text: formatLockedPackage(locked) }];
};

export const buildPackageText = (name: PackageName, locked: LockedPackage | null): Span[] =>
{
  return [{ role: 'content', text: `${formatPackageDisplayName(name)} ` }, ...buildLockedText(locked)];
};
