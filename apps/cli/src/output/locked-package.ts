import type { LockedPackage } from '@rattlebell/contract/lockfile';
import type { DependencyListName } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';

import { formatPackageDisplayName } from '@rattlebell/contract/names';

import type { Block, Span } from './blocks.ts';

import { formatWaivingListNote } from '../lib/dependency-lists.ts';
import { formatLockedPackage } from '../lib/locked-packages.ts';
import { buildNext } from './blocks.ts';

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

// Empty text for a list that waives nothing, which the drawings print as nothing.
export const buildWaivingListSpan = (list: DependencyListName | null): Span =>
{
  return { role: 'attention', text: formatWaivingListNote(list) };
};

export const listInstallSteps = (packages: { locked: LockedPackage | null; }[]): Block[] =>
{
  const isInstallMissing = packages.some((entry) => entry.locked === null);

  return isInstallMissing ? [buildNext({ command: 'install', text: null })] : [];
};
