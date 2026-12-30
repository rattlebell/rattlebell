import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import { listWeakeningChanges } from '@rattlebell/contracts-comparison/contract-change';

import type { UnservedContractsCause } from '../loaded-contracts.ts';
import type { PackageComparisonCompared, PackageComparisonNotCompared } from './versions-comparison.ts';

type ReviewComparisonNotCompared = PackageComparisonNotCompared & {
  // The version without contracts, the earlier one where both lack them.
  missingVersion: Version;
  // request-failed: the registry gave no answer, and the reason and the fix are those of its error.
  cause: UnservedContractsCause | 'request-failed';
  // A sentence.
  fix: string;
};

// A registry package that goes from one version to another.
export type ReviewedPackage = {
  name: PackageName;
  previousVersion: Version;
  version: Version;
  comparison: PackageComparisonCompared | ReviewComparisonNotCompared;
};

export type ContractReview = {
  // By name.
  packages: ReviewedPackage[];
};

// Also a move nobody could compare, since nothing tells that it keeps what a caller relies on.
export const isWeakerMove = ({ comparison }: ReviewedPackage): boolean =>
{
  switch (comparison.kind)
  {
    case 'compared':
      return listWeakeningChanges(comparison).length > 0;
    case 'not-compared':
      return true;
  }
};
