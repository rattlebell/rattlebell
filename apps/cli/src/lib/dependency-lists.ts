import type { DependencyListName } from '@rattlebell/contract/manifest';

// Follows the package in a line of text; empty for a package in no list that waives the platform rule.
export const formatWaivingListNote = (list: DependencyListName | null): string =>
{
  return list === null || list === 'dependencies' ? '' : ` (in ${list})`;
};
