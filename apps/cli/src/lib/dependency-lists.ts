import type { DependencyListName } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { Range, Version } from '@rattlebell/contract/versions';

import { formatPackageDisplayName } from '@rattlebell/contract/names';

import type { CallOptions } from './shell-arguments.ts';

import { formatPackageArgument } from './package-arguments.ts';
import { listOptionWords, quoteShellArgument } from './shell-arguments.ts';

// The flag of bell add that writes to the list; null for the list it writes to without one.
const addFlags: Record<DependencyListName, string | null> = {
  dependencies: null,
  unsafeDependencies: '--unsafe',
  failedProofDependencies: '--allow-failed-proof',
};

export type AddedPackage = {
  name: PackageName;
  // null leaves the range to bell add, which settles a caret range.
  range: Range | Version | null;
};

export const formatAddCommand = (params: {
  // Without the flag of the list.
  options: Omit<CallOptions, 'registry'>;
  // The value of --registry the call needs, null for none.
  registry: string | null;
  packages: AddedPackage[];
  list: DependencyListName;
}): string =>
{
  const flag = addFlags[params.list];
  const words = [
    'bell add',
    ...listOptionWords({ ...params.options, registry: params.registry }),
    ...params.packages.map(({ name, range }) => quoteShellArgument(formatPackageArgument(name, range))),
  ];

  return (flag === null ? words : [...words, flag]).join(' ');
};

export const formatUpdateCommand = (params: {
  options: Omit<CallOptions, 'registry'>;
  // The value of --registry the call needs, null for none.
  registry: string | null;
  // Without one, the command updates every package.
  names: PackageName[];
}): string =>
{
  return [
    'bell update',
    ...listOptionWords({ ...params.options, registry: params.registry }),
    ...params.names.map(formatPackageDisplayName),
  ].join(' ');
};

// The command that moves each package a security advisory reaches, whichever one names it. The registry is the value of
// --registry the call needs, null for none.
export const formatAdvisoryFixCommand = (registry: string | null): string =>
{
  return ['bell audit', ...listOptionWords({ fix: true, registry: registry })].join(' ');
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
