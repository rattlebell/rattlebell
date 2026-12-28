import type { DependencyListName } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { Range, Version } from '@rattlebell/contract/versions';

import { formatPackageDisplayName } from '@rattlebell/contract/names';

import { formatPackageArgument } from './package-arguments.ts';
import { quoteShellArgument } from './shell-arguments.ts';

// The flag of bell add that writes to the list; null for the list it writes to without one.
const addFlags: Record<DependencyListName, string | null> = {
  dependencies: null,
  unsafeDependencies: '--unsafe',
  failedProofDependencies: '--allow-failed-proof',
};

export const formatAddCommand = (params: {
  name: PackageName;
  // null leaves the range to bell add, which settles a caret range.
  range: Range | Version | null;
  list: DependencyListName;
}): string =>
{
  const argumentText = quoteShellArgument(formatPackageArgument(params.name, params.range));
  const flag = addFlags[params.list];

  return flag === null ? `bell add ${argumentText}` : `bell add ${argumentText} ${flag}`;
};

// Without a name, the command that updates every package.
export const formatUpdateCommand = (names: PackageName[]): string =>
{
  return ['bell update', ...names.map(formatPackageDisplayName)].join(' ');
};

// Whether the list is unsafeDependencies: the field isUnsafe of a --json result, for the scripts that read no list.
export const isUnsafeList = (list: DependencyListName | null): boolean =>
{
  return list === 'unsafeDependencies';
};

// Follows the package in a line of text; empty for a package in no list that waives the platform rule.
export const formatWaivingListNote = (list: DependencyListName | null): string =>
{
  return list === null || list === 'dependencies' ? '' : ` (in ${list})`;
};
