import type { ContractChange, ContractChangeTier } from '@rattlebell/contracts-comparison/contract-change';

import { specCompiler } from '@rattlebell/contract/package-document.fixtures';

import type { ContractsOrigin } from '../loaded-contracts.ts';
import type { ReviewedPackage } from './contract-review.ts';
import type { PackageComparisonCompared } from './versions-comparison.ts';

import { toSpecName, toSpecVersion } from '../../testing/dependency-commands.ts';

type SpecMove = {
  name: string;
  previousVersion: string;
  version: string;
};

// The function lost the clause that says what it returns.
export const buildSpecLostClause = (path: string, tier: ContractChangeTier = 'weaker'): ContractChange =>
{
  return {
    subject: 'function',
    path: path,
    tier: tier,
    detail: { kind: 'part-removed', part: { kind: 'clause', name: 'ensures' }, before: 'result ≡ x + x' },
    canStemFromCompilers: false,
  };
};

export const buildSpecComparison = (params: {
  before: string;
  after: string;
  origin: ContractsOrigin;
  changes: ContractChange[];
}): PackageComparisonCompared =>
{
  return {
    kind: 'compared',
    changes: params.changes,
    unchangedFunctionCount: 12,
    unchangedTypeCount: 1,
    before: { version: toSpecVersion(params.before), compiler: specCompiler, origin: params.origin },
    after: { version: toSpecVersion(params.after), compiler: specCompiler, origin: params.origin },
  };
};

export const buildSpecReviewedPackage = (move: SpecMove, changes: ContractChange[]): ReviewedPackage =>
{
  return {
    name: toSpecName(move.name),
    previousVersion: toSpecVersion(move.previousVersion),
    version: toSpecVersion(move.version),
    comparison: buildSpecComparison({
      before: move.previousVersion,
      after: move.version,
      origin: 'registry',
      changes: changes,
    }),
  };
};

// The registry holds no contracts of the later version.
export const buildSpecUncomparedPackage = (move: SpecMove): ReviewedPackage =>
{
  return {
    name: toSpecName(move.name),
    previousVersion: toSpecVersion(move.previousVersion),
    version: toSpecVersion(move.version),
    comparison: {
      kind: 'not-compared',
      reason: `The registry holds no contracts of ${move.name} ${move.version}.`,
      missingVersion: toSpecVersion(move.version),
      cause: 'none',
      fix: `Run \`bell diff ${move.name}@${move.previousVersion} ${move.name}@${move.version}\`.`,
    },
  };
};
